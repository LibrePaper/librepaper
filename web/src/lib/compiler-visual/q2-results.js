import DOMPurify from "dompurify";
import { quartoResultsDocument } from "../engines/quarto.js";

const ANCHOR = "data-lp-q2-result";
const INLINE_TAGS = ["span", "code", "strong", "em", "b", "i", "s", "sub", "sup", "br", "img"];
const BLOCK_TAGS = ["div", "p", "pre", "hr", "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td", "ul", "ol", "li", "figure", "figcaption", ...INLINE_TAGS];
const IMAGE_DATA = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i;

function savedFragment(html, inline) {
  const fragment = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: BLOCK_TAGS,
    ALLOWED_ATTR: ["colspan", "rowspan", "alt", "src"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOWED_URI_REGEXP: IMAGE_DATA,
    RETURN_DOM_FRAGMENT: true,
  });
  if (inline && [...fragment.querySelectorAll("*")].some(node => !INLINE_TAGS.includes(node.localName))) return null;
  for (const image of fragment.querySelectorAll("img")) {
    if (!IMAGE_DATA.test(image.getAttribute("src") ?? "")) image.remove();
  }
  return fragment;
}

function byLocation(entries, main, inline = false) {
  return new Map(entries.map(entry => [locationKey(entry.path ?? main, entry.line, inline ? entry.column : 0), entry]));
}

function locationKey(file, line, column = 0) {
  return JSON.stringify([file, line, column]);
}

function lineStarts(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index++) if (text[index] === "\n") starts.push(index + 1);
  return starts;
}

function makeOutput(doc, { inline, entry, fragment }, strings) {
  const node = doc.createElement(inline ? "span" : "div");
  node.className = inline ? "lp-inline-output" : "lp-cell-output";
  if (entry.stale) {
    node.classList.add("lp-cell-output-stale");
    const badge = doc.createElement(inline ? "span" : "div");
    badge.className = "lp-stale-badge";
    badge.textContent = strings.output_stale;
    node.append(badge);
  }
  node.append(fragment);
  return node;
}

/** Render a disposable Quarto preview and place saved results at verified anchors. */
export async function q2ResultsDraft(tree, render) {
  try {
    const { main, texts, assets, quartoResults: results } = tree;
    const source = texts?.[main];
    if (!results || !main.endsWith(".qmd") || typeof source !== "string") return null;
    const { sidecar, parsedCells, inlines: inlineRecords, defaults } = await quartoResultsDocument(source, { path: main, files: texts, results });
    const outputs = byLocation(sidecar.outputs, main);
    const inlines = byLocation(sidecar.inlines ?? [], main, true);
    if (outputs.size !== sidecar.outputs.length || inlines.size !== (sidecar.inlines?.length ?? 0)) return null;

    const starts = new Map();
    const edits = new Map();
    const placements = new Map();
    const nonce = globalThis.crypto.randomUUID();
    const add = (file, from, to, inline, entry) => {
      const key = `${nonce}-${placements.size}`;
      const tag = inline ? "span" : "div";
      const fragment = entry ? savedFragment(entry.html, inline) : null;
      if (entry && !fragment) return false;
      placements.set(key, { tag, inline, entry, fragment });
      const marker = `<${tag} ${ANCHOR}="${key}">${key}</${tag}>`;
      if (!edits.has(file)) edits.set(file, []);
      edits.get(file).push({ from, to, replacement: inline ? marker : `\n\n${marker}\n\n` });
      return true;
    };

    for (const [file, cells] of parsedCells) {
      for (const cell of cells) {
        const cellOptions = { ...defaults, ...cell.options };
        const key = locationKey(file, cell.startLine + 1);
        const hide = cellOptions.include === false || cellOptions.echo === false;
        const suppressOutput = cellOptions.include === false || cellOptions.output === false || cellOptions.results === "hide";
        const entry = suppressOutput ? null : outputs.get(key);
        outputs.delete(key);
        if (hide && /^(?:fig|tbl|lst)-/.test(cell.label)) return null;
        if (!hide && !entry) continue;
        if (!add(file, hide ? cell.sourceStart : cell.sourceEnd, cell.sourceEnd, false, entry)) return null;
      }
    }

    for (const record of inlineRecords) {
      const key = locationKey(record.file, record.line, record.column);
      const entry = inlines.get(key);
      if (!entry) continue;
      inlines.delete(key);
      if (!starts.has(record.file)) starts.set(record.file, lineStarts(texts[record.file]));
      const start = starts.get(record.file)[record.line - 1];
      if (!add(record.file, start + record.start, start + record.end, true, entry)) return null;
    }
    if (outputs.size || inlines.size) return null;

    const draft = { ...texts };
    for (const [file, patches] of edits) {
      let end = texts[file].length;
      for (const { from, to, replacement } of patches.sort((a, b) => b.from - a.from || b.to - a.to)) {
        if (!Number.isInteger(from) || from < 0 || to < from || to > end) return null;
        draft[file] = draft[file].slice(0, from) + replacement + draft[file].slice(to);
        end = from;
      }
    }

    const html = await render({ main, texts: draft, assets });
    if (typeof html !== "string" || !html) return null;
    if (!placements.size && !sidecar.note) return html;

    const doc = new DOMParser().parseFromString(html, "text/html");
    const content = doc.querySelector("#quarto-document-content") ?? doc.body;
    if (content.querySelector(".cell-output, .lp-cell-output, .lp-inline-output")) return null;
    const anchors = [...doc.querySelectorAll(`[${ANCHOR}]`)];
    if (anchors.length !== placements.size) return null;
    for (const anchor of anchors) {
      const key = anchor.getAttribute(ANCHOR);
      const placement = placements.get(key);
      if (!placement || !content.contains(anchor) || anchor.localName !== placement.tag ||
          anchor.attributes.length !== 1 || anchor.childNodes.length !== 1 ||
          anchor.firstChild?.nodeType !== Node.TEXT_NODE || anchor.textContent.trim() !== key ||
          anchor.closest("pre, code, script, style, textarea, template")) return null;
      placements.delete(key);
      if (placement.entry) anchor.replaceWith(makeOutput(doc, placement, sidecar.strings));
      else anchor.remove();
    }

    if (sidecar.note) {
      const note = doc.createElement("p");
      note.className = "lp-results-note";
      note.textContent = sidecar.note;
      content.prepend(note);
    }
    const rendered = doc.documentElement.outerHTML;
    // A token surviving elsewhere (e.g. in generated navigation) means the
    // renderer moved or copied an anchor beyond the verified DOM position.
    return rendered.includes(nonce) ? null : `<!DOCTYPE html>\n${rendered}`;
  } catch { return null; }
}
