// Typst blocks for visual mode: the setup every block is compiled after, and
// which opaque objects the compiler draws. Pure: the parser's snapshot is the
// only input, so this runs in a unit test without the Typst compiler.

import { parseDocument } from "./parse.js";

// A top-level rule that sets the document up. A block is compiled after the
// setup rules that precede it, in order. An include is never replayed: Typst does not let
// definitions or set/show rules escape an included file.
const SETUP = /^\s*#(?:set|show|let|import)(?![\w-])/;

// A call to a document or package function: `#name(`, `#name[`, `#mod.name(`,
// `#name.with(`. The name is read separately, so setup and bibliography
// calls can be excluded.
const CALL = /^#([A-Za-z_][\w-]*)(?:\.[A-Za-z_][\w-]*)*\s*[([]/;
const NOT_DRAWN = new Set(["set", "show", "let", "import", "include", "bibliography"]);

// A whole-document show rule (`#show: template.with(...)`) writes around every body.
const WHOLE_DOCUMENT_SHOW = /^#show\s*:/;

/** @type {{ source: string, entries: Array<{ from: number, text: string }> } | null} */
let last = null;

/**
 * Setup rules preceding a Typst block, in order, one per line. Includes are
 * left out. `snapshot` is the
 * parse of `source` when the caller has it, else the document is parsed here.
 * @param {string} source
 * @param {{ source: string, blocks: any[] } | null} [snapshot]
 * @param {number} [blockFrom] only setup rules before this offset are included
 * @returns {string}
 */
export function typstSetupPrefix(source, snapshot = null, blockFrom = source.length) {
  if (!last || last.source !== source) {
    const parsed = snapshot && snapshot.source === source ? snapshot : parseDocument(source, "typst");
    const entries = [];
    for (const block of parsed.blocks) {
      // A template's show rule arrives as a container whose arguments are edited in place.
      const template = block.kind === "container" && block.role === "template";
      if (block.kind !== "opaque" && !template) continue;
      const text = template ? source.slice(block.from, block.to) : block.text ?? source.slice(block.from, block.to);
      if (SETUP.test(text)) entries.push({ from: block.from, text: text.trim() + "\n" });
    }
    last = { source, entries };
  }
  let end = 0;
  while (end < last.entries.length && last.entries[end].from < blockFrom) end++;
  return last.entries.slice(0, end).map(entry => entry.text).join("");
}

/**
 * Whether a prefix holds a whole-document show rule, the kind that writes
 * a frame around every body the prefix is replayed in front of.
 * @param {string} prefix
 */
export function typstHasTemplate(prefix) {
  return prefix.split("\n").some((line) => WHOLE_DOCUMENT_SHOW.test(line));
}

/**
 * Whether an object is a Typst block the compiler should draw: a block-level,
 * unannotated opaque object that is one call to a function (not a setup
 * rule, an include, the bibliography, a code block or math). Anything else
 * stays source.
 * @param {{ source?: unknown, format?: string, inline?: boolean, presentation?: string | null }} object
 * @returns {boolean}
 */
export function typstRenderable(object) {
  if (!object || object.format !== "typst" || object.inline || object.presentation) return false;
  if (typeof object.source !== "string") return false;
  const match = CALL.exec(object.source.trim());
  return Boolean(match) && !NOT_DRAWN.has(match[1]);
}
