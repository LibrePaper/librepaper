import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createPaperRenderer,
  currentPaperRenderer,
  loadPaperRenderer,
} from "../../src/lib/paper/renderer.js";
import { paperStylesheet } from "../../src/lib/paper/style.js";

// The renderer is the preview's own module, so it is the one the build ships.
const bytes = readFileSync(new URL("../../wasm/markdown.wasm", import.meta.url));
const renderer = await createPaperRenderer(bytes);

// A heading renders as an HTML heading, with no page wrapper around it.
{
  const html = renderer.render("# Hi");
  assert.match(html, /<h1/);
  assert.doesNotMatch(html, /<body|<html/);
}

// The footnotes list is taken out of the block, but the reference stays in the text.
{
  const html = renderer.render("Para[^1].\n\n[^1]: note");
  assert.match(html, /<sup/);
  assert.doesNotMatch(html, /footnotes/);
}

// The Org module renders the same way: its sections come out as HTML, and no
// empty section is left in the block.
{
  const orgRenderer = await createPaperRenderer(readFileSync(new URL("../../wasm/org.wasm", import.meta.url)));
  const html = orgRenderer.render("* Heading\n\nSome *bold* text.");
  assert.match(html, /<h1/);
  assert.match(html, /<b>bold<\/b>/);
  assert.doesNotMatch(html, /<section><\/section>/);
}

// An Org header's title, author and date come out as the title block; a block without them has none.
{
  const orgRenderer = await createPaperRenderer(readFileSync(new URL("../../wasm/org.wasm", import.meta.url)));
  const header = orgRenderer.render("#+TITLE: T\n#+AUTHOR: A\n#+bibliography: refs.bib");
  assert.match(header, /^<header class="title-block">/);
  assert.match(header, /<h1 class="title">T<\/h1>/);
  assert.match(header, /<p class="author">A<\/p>/);
  assert.doesNotMatch(header, /refs\.bib/);
  assert.doesNotMatch(orgRenderer.render("Some text."), /title-block/);
}

// A repeat render of the same source gives the same HTML.
{
  assert.equal(renderer.render("# Same"), renderer.render("# Same"));
}

// Before anything has loaded, there is no renderer to hand out, and loading
// with no module URL configured rejects.
{
  assert.equal(currentPaperRenderer(), null);
  delete globalThis.LIBREPAPER_MODULES;
  await assert.rejects(loadPaperRenderer());
}

// The stylesheet is scoped to the block container and its page layout is
// undone. The page's :root variables carry over onto the scope root, and the
// dark theme class (on the editor, outside the scope) reaches them.
{
  const css = paperStylesheet("body { color: red; max-width: 46rem }\n:root { --ink: #000 }\n.lp-dark { --ink: #fff }\n.lp-dark img { background: #fff }\nh1 { margin-top: 1em }");
  assert.ok(css.includes("@scope (.cm-lp-paper)"));
  assert.ok(css.includes(":scope {"));
  assert.doesNotMatch(css, /:root/);
  assert.doesNotMatch(css, /body\s*\{/);
  assert.match(css, /:scope \{ --ink: #000 \}/);
  assert.match(css, /\.lp-dark :scope \{ --ink: #fff \}/);
  assert.match(css, /\.lp-dark :scope img \{/);
  assert.doesNotMatch(css, /cm-lp-paper-dark/);
  const both = paperStylesheet(":root.lp-dark { --ink: #fff }\n.lp-dark :root { --a: 1 }");
  // Both spellings of the dark root are rewritten (the stylesheet also adds
  // its own `.lp-dark :scope` editor-colour rule).
  assert.match(both, /\.lp-dark :scope \{ --ink: #fff \}/);
  assert.match(both, /\.lp-dark :scope \{ --a: 1 \}/);
}

// A Quarto document's saved outputs, passed as the sidecar, are folded into the
// block of the cell they were made from; without a sidecar they are not.
{
  const source = "Intro\n\n```{r}\nx <- 1\n```\n";
  const sidecar = JSON.stringify({ outputs: [{ line: 3, html: "<p>saved</p>", stale: false }], note: "", strings: {} });
  const withOutput = renderer.renderBlocks(source, "main.qmd", sidecar);
  assert.ok(withOutput.some((block) => block.html.includes("saved")));
  const without = renderer.renderBlocks(source, "main.qmd");
  assert.ok(!without.some((block) => block.html.includes("saved")));
}

// The sidecar does not outlive its document: a single block rendered after it
// (a code card's code) carries no results note.
{
  const source = "Intro\n\n```{r}\nx <- 1\n```\n";
  const sidecar = JSON.stringify({ outputs: [{ line: 3, html: "<p>saved</p>", stale: false }], note: "NOTE-FROM-RUN", strings: {} });
  assert.ok(renderer.renderBlocks(source, "main.qmd", sidecar).some((block) => block.html.includes("NOTE-FROM-RUN")));
  assert.ok(!renderer.render("```r\nx <- 1\n```\n").includes("NOTE-FROM-RUN"));
}

// Grouped typography precedes individual heading margins in the house stylesheet.
{
  const css = paperStylesheet("body { font: 18px/1.6 serif; } p { margin: 0 0 1em } h1,h2 { font-weight: bold } h2 { margin: 2em 0 }");
  assert.ok(css.includes("h2:first-child { margin-top: max(0px, calc(2em - 1 * 18px))"));
}

// Typst-only title and spacing rules are anchored to template structure.
{
  const css = paperStylesheet(":root { --lp-ink: #111; --lp-muted: #555 } h2 { margin: 2.75rem 0 .7rem }");
  const typst = css.slice(css.indexOf(":scope:where(.cm-lp-paper-typst *)"));
  assert.match(typst, /header\.title-block.*font-size: clamp/s);
  assert.ok(typst.includes("header.title-block > div[style*=\"text-align: left\"] > div > p:first-child > strong"));
  assert.ok(typst.includes("header.title-block { margin-bottom: 1rem; padding-bottom: .7rem; }"));
  assert.ok(typst.includes("font-variant-caps"));
  assert.ok(typst.includes("div:first-child:empty + div[style*=\"text-align: left\"] > div:first-child"));
  assert.ok(typst.includes("div:nth-child(2) > :is(h2, h3) { margin-block: .75em .35em; }"));
  assert.doesNotMatch(css, /:scope h2:not\(\.ltx_title\)/);
}
