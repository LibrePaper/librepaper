// The lock, over every place a caret can be in a real document.
//
// "Keep in step" is a heuristic: it takes the words at the caret and looks for
// them in the other pane. What matters is not that it is clever but that it
// almost never comes up empty -- a lock that says "nothing to jump to" every
// few clicks reads as broken, whatever it says about itself. It used to fail
// at 6% of the positions in the markdown example and 12% in the typst one,
// because it only ever looked at the caret's own line: a blank line between
// paragraphs, a formula and a fenced block have no words to find.
//
// Run by `make test`, against the examples as they are actually published.
import { existsSync, readFileSync } from "node:fs";
import { documentPlaceFor, sourcePlaceFor, sourcePlaceInTree } from "../../src/lib/sync.js";
import { renderCitations, renderHtml, renderQuarto, renderTypst } from "../helpers/render.js";

// A caret every few characters is enough to catch a whole line going missing,
// and keeps this a second rather than a minute.
const STEP = 3;
// What is tolerated. Zero would be a promise this cannot keep for every
// document anyone writes; a document where one position in fifty finds nothing
// is still a lock that works.
const ALLOWED = 0.02;
// Set LIBREPAPER_SYNC_DIAGNOSTICS=1 to print individual inverse-map samples
// for locating tutorial-specific mismatches. This does not affect scoring.
const DIAGNOSTICS = process.env.LIBREPAPER_SYNC_DIAGNOSTICS === "1";

const EXAMPLES = [
  // The markdown tutorial cites a bibliography, so the deployment renders it
  // with the citations module rather than the plain markdown one.
  ["docs/examples/tutorial-markdown/librepaper.md", renderCitations, "markdown"],
  ["docs/examples/tutorial-typst/librepaper.typ", renderTypst, "typst"],
  ["docs/examples/tutorial-html/librepaper.html", renderHtml, "html"],
  // The Quarto tutorial cites too, and is drafted before it is rendered, so
  // it goes through the same path the browser takes for a bibliography.
  ["docs/examples/tutorial-quarto/librepaper.qmd", renderQuarto, "quarto"],
];

// Where a caret can be. In markdown and typst, anywhere below the front
// matter: the rest of the file is text somebody typed. In HTML most of the
// file is not -- a tag, a stylesheet, a script, a base64 image -- and a caret
// there has nothing to find in the document for the same reason a reader
// cannot see it. What is measured is the text nodes with words in them, which
// is the source an author reads.
function places(source, format) {
  const out = new Uint8Array(source.length);
  if (format !== "html") {
    out.fill(1);
    // YAML front matter is metadata, not prose, for the same reason an HTML
    // <head> is: a caret in "bibliography: references.bib" has nothing to
    // find in the document because the reader is never shown it.
    const matter = source.match(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?:\r?\n|$)/);
    if (matter) out.fill(0, 0, matter[0].length);
    return out;
  }
  const markup = /<(script|style)\b[^>]*>[\s\S]*?<\/\1>|<head\b[\s\S]*?<\/head>|<[^>]*>/gi;
  let at = 0;
  const keep = (from, to) => {
    if (/\w/.test(source.slice(from, to))) out.fill(1, from, to);
  };
  for (const match of source.matchAll(markup)) {
    keep(at, match.index);
    at = match.index + match[0].length;
  }
  keep(at, source.length);
  // A run of a hundred characters with no space in it is a data URI or a
  // minified line, not a sentence.
  for (const match of source.matchAll(/\S{100,}/g)) {
    out.fill(0, match.index, match.index + match[0].length);
  }
  return out;
}

// The source of a tutorial.
function sourceOf(file) {
  const url = new URL(`../../../${file}`, import.meta.url);
  return existsSync(url) ? readFileSync(url, "utf8") : null;
}

const beside = (directory, path) =>
  readFileSync(new URL(`../../../docs/examples/${directory}/${path}`, import.meta.url), path.endsWith(".png") ? undefined : "utf8");

function renderInputOf(source, format) {
  if (format === "typst") {
    return { main: "librepaper.typ", texts: {
      "librepaper.typ": source,
      "sections/rendering.typ": beside("tutorial-typst", "sections/rendering.typ"),
      "references.bib": beside("tutorial-typst", "references.bib"),
    }, assets: { "librepaper-icon.png": beside("tutorial-typst", "librepaper-icon.png") } };
  }
  // Without the .bib the citation renders as an unresolved key, which is a
  // different document from the one a reader is shown.
  if (format === "quarto") {
    return { main: "librepaper.qmd", texts: {
      "librepaper.qmd": source,
      "sections/rendering.qmd": beside("tutorial-quarto", "sections/rendering.qmd"),
      "references.bib": beside("tutorial-quarto", "references.bib"),
    }, assets: { "librepaper-icon.png": beside("tutorial-quarto", "librepaper-icon.png") } };
  }
  if (format === "markdown") {
    return { main: "librepaper.md", texts: {
      "librepaper.md": source,
      "references.bib": beside("tutorial-markdown", "references.bib"),
    }, assets: {} };
  }
  return source;
}

let bad = false;
for (const [file, render, format] of EXAMPLES) {
  const source = sourceOf(file);
  const renderInput = source === null ? null : renderInputOf(source, format);
  const rendered = source === null ? null : await render(renderInput, file);
  if (rendered === null) {
    console.log(`sync: ${file} is not built; run \`make examples\``);
    continue;
  }
  const prose = places(source, format);

  let missed = 0;
  let tried = 0;
  const kinds = {};
  for (let at = 0; at < source.length; at += STEP) {
    if (!prose[at]) continue;
    tried++;
    if (documentPlaceFor(source, at, rendered, format)) continue;
    missed++;
    const line = source.slice(source.lastIndexOf("\n", Math.max(0, at - 1)) + 1).split("\n")[0];
    const kind = line.trim() === "" ? "blank line" : /^\s*[#=]/.test(line) ? "heading" : "prose";
    kinds[kind] = (kinds[kind] || 0) + 1;
  }

  // And the other way, from a place in the document back to the source. Here
  // the answer is an offset a caret is put at, so it is not enough that one
  // was found: it has to be the right one. The word the document has at that
  // place must be the word the source has where the caret would land -- a
  // position into some intermediate copy of the text would pass "found" and
  // put the caret in the header.
  const word = (text, at) => text.slice(at).match(/[\w'’-]+/)?.[0]?.toLowerCase() || "";
  let back = 0;
  let misplaced = 0;
  let backTried = 0;
  for (let at = 0; at < rendered.length; at += STEP) {
    backTried++;
    const place = sourcePlaceFor(rendered, at, source, format);
    if (place === null) {
      back++;
      continue;
    }
    // The phrase that matched may have been taken a few windows either side of
    // the caret, which is what `sourcePlaceFor` falls back to, so what is asked
    // is that the word landed on is one the document has within that reach --
    // not that it is the exact one under the caret.
    const REACH = 600;
    const landed = word(source, place);
    const near = rendered.slice(Math.max(0, at - REACH), at + REACH).toLowerCase();
    if (landed && !near.includes(landed)) {
      misplaced++;
      if (DIAGNOSTICS && misplaced <= 40) {
        const expected = rendered.slice(Math.max(0, at - 90), Math.min(rendered.length, at + 90)).replace(/\s+/g, " ").trim();
        const sourceLine = source.slice(source.lastIndexOf("\n", Math.max(0, place - 1)) + 1).split("\n")[0];
        console.error(`  map sample ${format} at rendered ${at} -> source ${place}: landed=${JSON.stringify(landed)} source=${JSON.stringify(sourceLine)} expected passage=${JSON.stringify(expected)}`);
      }
    }
  }

  const rate = missed / tried;
  const backRate = back / backTried;
  const placedRate = misplaced / backTried;
  console.log(
    `sync: ${file} — ${(rate * 100).toFixed(1)}% of carets and ${(backRate * 100).toFixed(1)}% of document places find nowhere, ` +
      `${(placedRate * 100).toFixed(1)}% land on the wrong words`,
  );
  if (rate > ALLOWED || backRate > ALLOWED || placedRate > ALLOWED) {
    bad = true;
    console.error(`  over the ${(ALLOWED * 100).toFixed(0)}% this is allowed to be: ${JSON.stringify(kinds)}`);
  }
}

// The other anchor -- a whole selection taken to a place in the source -- was
// measured here too, against the same corpus. It is not measured here any
// more because it is not done here any more: a comment's source range is
// worked out by the server, in `room::locate`, from the words a browser saw.
// What that does is covered by that module's own tests; what is left in this
// file is caret syncing, which is still both sides' business.

// A document is a directory, so the lock has to say which file as well as
// where in it. This is the case the one-file examples above cannot cover: two
// texts, both of whose prose is in the one rendered page, and a click in the
// page that has to land in the right one.
//
// Built here rather than added to docs/examples/: it exists to exercise the lock
// across files, and a document that is only ever compiled by this check does
// not belong in the set a reader can open.
{
  const tree = {
    main: "main.typ",
    texts: {
      "main.typ": [
        '#import "chapter.typ": later',
        "",
        "= The opening",
        "",
        "The first chapter argues that the estimator is consistent under",
        "the stated assumptions, which is weaker than it sounds.",
        "",
        "#later()",
        "",
      ].join("\n"),
      "chapter.typ": [
        "#let later() = [",
        "  = The second part",
        "",
        "  Here the argument turns to the variance, where the interesting",
        "  behaviour is, and where the simulations disagree with the theory.",
        "]",
        "",
      ].join("\n"),
    },
  };
  const rendered = renderTypst(tree, "main.typ");
  if (rendered === null) {
    console.log("sync: no typst module built; skipping the two-file case");
  } else {
    const formatOf = () => "typst";
    // A phrase from each file, found in the rendered page, and asked for
    // back: the lock must name the file the words were written in, not the
    // file that happens to be open.
    const cases = [
      ["consistent under", "main.typ"],
      ["simulations disagree", "chapter.typ"],
    ];
    for (const [phrase, wanted] of cases) {
      const at = rendered.indexOf(phrase.split(" ")[0]);
      const found = at < 0 ? null : sourcePlaceInTree(rendered, at, tree, { formatOf });
      const ok = found && found.path === wanted;
      console.log(
        `sync: "${phrase}" traced to ${found ? found.path : "nowhere"}` +
          (ok ? "" : ` — expected ${wanted}`),
      );
      if (!ok) bad = true;
    }
    // And the file on screen is tried first, which is what stops a phrase
    // that appears in two chapters jumping somebody out of the one they are
    // editing.
    const both = {
      main: "main.typ",
      texts: { "main.typ": "the same sentence here\n", "other.typ": "the same sentence here\n" },
    };
    const open = sourcePlaceInTree("the same sentence here", 4, both, {
      open: "other.typ",
      formatOf,
    });
    if (!open || open.path !== "other.typ") {
      console.error("  the open file was not tried first");
      bad = true;
    }
  }
}

if (bad) process.exit(1);
