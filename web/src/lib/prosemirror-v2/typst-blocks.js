// Typst blocks for visual mode: the setup every block is compiled after, and
// which opaque objects the compiler draws. Pure: the parser's snapshot is the
// only input, so this runs in a unit test without the Typst compiler.

import { parseDocument } from "./parse.js";

// A top-level rule that sets the document up. Each block is compiled after
// all of them, in order. An include is never replayed: Typst does not let
// definitions or set/show rules escape an included file.
const SETUP = /^\s*#(?:set|show|let|import)(?![\w-])/;

// A call to a document or package function: `#name(`, `#name[`, `#mod.name(`,
// `#name.with(`. The name is read separately, so setup and bibliography
// calls can be excluded.
const CALL = /^#([A-Za-z_][\w-]*)(?:\.[A-Za-z_][\w-]*)*\s*[([]/;
const NOT_DRAWN = new Set(["set", "show", "let", "import", "include", "bibliography"]);

// A whole-document show rule (`#show: template.with(...)`) writes around every body.
const WHOLE_DOCUMENT_SHOW = /^#show\s*:/;

/** @type {{ source: string, prefix: string } | null} the last prefix, by its source */
let last = null;

/**
 * The Typst every block is compiled after: each top-level setup rule of the
 * document, in order, one per line. Includes are left out. `snapshot` is the
 * parse of `source` when the caller has it, else the document is parsed here.
 * @param {string} source
 * @param {{ source: string, blocks: any[] } | null} [snapshot]
 * @returns {string}
 */
export function typstSetupPrefix(source, snapshot = null) {
  if (last && last.source === source) return last.prefix;
  const parsed = snapshot && snapshot.source === source ? snapshot : parseDocument(source, "typst");
  let prefix = "";
  for (const block of parsed.blocks) {
    // A template's show rule arrives as a container whose arguments are edited in place.
    const template = block.kind === "container" && block.role === "template";
    if (block.kind !== "opaque" && !template) continue;
    const text = template ? source.slice(block.from, block.to) : block.text ?? source.slice(block.from, block.to);
    if (SETUP.test(text)) prefix += text.trim() + "\n";
  }
  last = { source, prefix };
  return prefix;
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
