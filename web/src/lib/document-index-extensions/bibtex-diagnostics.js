// BibTeX checks for the source editor. They flag four mistakes that a .bib
// file is likely to hold while it is being typed: an entry that is not closed,
// a comma missing between fields, an entry with no citation key, and a
// citation key that more than one entry uses. Any other parse error is left
// alone, since it may be BibTeX the grammar does not know. A false alarm is
// worse than a missed mistake, so each check stays narrow.

import { linter } from "@codemirror/lint";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { m } from "../paraglide/messages.js";

/** @typedef {import("@lezer/common").SyntaxNode} SyntaxNode */
/** @typedef {import("@codemirror/lint").Diagnostic} LintDiagnostic */
/** @typedef {"unclosed-entry" | "missing-comma" | "missing-key" | "duplicate-key"} BibtexCode */
/** @typedef {{ code: BibtexCode, from: number, to: number, name?: string }} BibtexProblem */

// Entries of these types hold no citation, so they are never checked.
const SPECIAL_TYPES = new Set(["string", "preamble", "comment"]);

// A field name followed by an equals sign, as it would start the next field.
const FIELD_START = /[A-Za-z][\w:+.\-]*\s*=/y;

/** The direct children of a node, in order. @param {SyntaxNode} node */
function childrenOf(node) {
  const out = [];
  for (let child = node.firstChild; child; child = child.nextSibling) out.push(child);
  return out;
}

/** Every node under `node`, in document order. @param {SyntaxNode} node @returns {Generator<SyntaxNode>} */
function* descendants(node) {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    yield child;
    yield* descendants(child);
  }
}

/** The first direct child with one of the given names. @param {SyntaxNode} node @param {...string} names */
function childNamed(node, ...names) {
  return childrenOf(node).find((child) => names.includes(child.name));
}

/**
 * Whether the tree has a closing brace or paren as a direct child of the
 * entry. Lezer often ends an entry early on an error, so this is only a hint.
 * @param {SyntaxNode} entry
 */
function hasClosingChild(entry) {
  return childrenOf(entry).some(
    (child) => (child.name === "CloseBrace" || child.name === "CloseParen") && child.to > child.from && !child.type.isError,
  );
}

/**
 * The end of an entry as BibTeX reads it: the position after its closing brace,
 * or after the first paren at brace depth 0 in a paren entry. The scan counts
 * braces only; quotes, backslashes and comments are not special. Returns -1
 * when the text ends first.
 * @param {string} text
 * @param {SyntaxNode} open the OpenBrace or OpenParen node that starts the entry
 * @returns {number}
 */
function realEnd(text, open) {
  const brace = open.name === "OpenBrace";
  let depth = 0;
  for (let i = open.from; i < text.length; i++) {
    const c = text[i];
    if (c === "{") {
      depth++;
    } else if (c === "}") {
      if (depth > 0) depth--;
      if (brace && depth === 0) return i + 1;
    } else if (c === ")" && !brace && depth === 0) {
      return i + 1;
    }
  }
  return -1;
}

/**
 * Whether a missing comma sits at `pos`: the whitespace before it is skipped,
 * and the text there ends a field value or the citation key, with a field name
 * and an equals sign after it. A % comment in between is not a value end, so
 * it never matches.
 * @param {import("@lezer/common").Tree} tree
 * @param {string} text
 * @param {number} pos
 * @returns {number} the end of the value or key, or -1
 */
function commaBefore(tree, text, pos) {
  let end = pos;
  while (end > 0 && /\s/.test(text[end - 1])) end--;
  if (end === 0) return -1;
  // Error recovery stretches Value over the whitespace after it, so the match
  // is on the string, number or macro inside it, which ends where the text does.
  /** @param {SyntaxNode} node */
  const ends = (node) => node.name === "CitationKey" || node.parent?.name === "Value";
  let node = tree.resolveInner(end, -1);
  while (node && node.to === end && !ends(node)) node = node.parent;
  if (!node || node.to !== end) return -1;
  let start = end;
  while (start < text.length && /\s/.test(text[start])) start++;
  FIELD_START.lastIndex = start;
  return FIELD_START.test(text) ? end : -1;
}

/**
 * The problems in a parsed .bib file, in document order. The function is pure:
 * it reads the tree and the text only.
 *
 * Where an entry really ends comes from the text, counted as BibTeX counts it,
 * because Lezer ends an entry early on an error. An entry that the text never
 * closes is reported once, and nothing at or after it is. A tree entry that
 * starts inside an entry BibTeX has read is debris (an @ in a URL, say) and is
 * skipped.
 * @param {import("@lezer/common").Tree} tree the parse of `text`
 * @param {string} text
 * @returns {BibtexProblem[]}
 */
export function bibtexProblems(tree, text) {
  /** @type {SyntaxNode[]} */
  const found = [];
  tree.iterate({
    enter(ref) {
      if (ref.name === "Entry") found.push(ref.node);
    },
  });
  found.sort((a, b) => a.from - b.from);

  /** @type {BibtexProblem[]} */
  const problems = [];
  const keys = new Set();
  let readTo = 0;

  for (const entry of found) {
    if (entry.from < readTo) continue;
    const typeNode = childNamed(entry, "EntryType");
    const open = childNamed(entry, "OpenBrace", "OpenParen");
    if (!typeNode || !open) continue;
    const type = text.slice(typeNode.from, typeNode.to).toLowerCase();
    const body = childNamed(entry, "EntryBody");
    const keyNode = body && childNamed(body, "CitationKey");

    const end = realEnd(text, open);
    if (end < 0) {
      // A special entry that never closes is not reported; the rest is left alone.
      if (!SPECIAL_TYPES.has(type)) {
        problems.push({ code: "unclosed-entry", from: entry.from, to: (keyNode || typeNode).to });
      }
      break;
    }
    readTo = end;
    if (SPECIAL_TYPES.has(type)) continue;

    const errors = [...descendants(entry)].filter((node) => node.type.isError);

    // The first place a comma is missing, tried at each error and at the end
    // of the entry when the tree has no closing brace. Only positions inside
    // the entry count.
    const positions = errors.map((node) => node.from);
    if (!hasClosingChild(entry)) positions.push(entry.to);
    for (const pos of positions.sort((a, b) => a - b)) {
      if (pos >= end) break;
      const valueEnd = commaBefore(tree, text, pos);
      if (valueEnd >= 0) {
        problems.push({ code: "missing-comma", from: valueEnd - 1, to: valueEnd });
        break;
      }
    }

    if (!keyNode && errors.length === 0 && hasClosingChild(entry)) {
      const between = text.slice(open.to, end - 1);
      if (between.trim() !== "") problems.push({ code: "missing-key", from: entry.from, to: typeNode.to });
    }

    if (keyNode) {
      const key = text.slice(keyNode.from, keyNode.to);
      if (keys.has(key)) problems.push({ code: "duplicate-key", from: keyNode.from, to: keyNode.to, name: key });
      else keys.add(key);
    }
  }

  return problems.sort((a, b) => a.from - b.from);
}

/**
 * The message for a problem, through Paraglide.
 * @param {BibtexProblem} problem
 * @returns {string}
 */
function messageOf({ code, name }) {
  switch (code) {
    case "unclosed-entry":
      return m.bibtex_diagnostics_unclosed_entry();
    case "missing-comma":
      return m.bibtex_diagnostics_missing_comma();
    case "missing-key":
      return m.bibtex_diagnostics_missing_key();
    default:
      return m.bibtex_diagnostics_duplicate_key({ name: name ?? "" });
  }
}

/**
 * The lint diagnostics for a BibTeX editor state, or none when the state is
 * not a BibTeX file or its tree is not complete yet.
 * @param {import("@codemirror/state").EditorState} state
 * @returns {LintDiagnostic[]}
 */
function bibtexLint(state) {
  if (syntaxTree(state).type.name !== "BibFile") return [];
  const tree = ensureSyntaxTree(state, state.doc.length, 100);
  if (!tree || tree.length < state.doc.length) return [];
  const text = state.doc.toString();
  return bibtexProblems(tree, text).map((problem) => ({
    from: problem.from,
    to: problem.to,
    severity: problem.code === "unclosed-entry" || problem.code === "missing-comma" ? "error" : "warning",
    source: "librepaper-bibtex",
    message: messageOf(problem),
  }));
}

/**
 * The lint source for BibTeX files. It reruns when the syntax tree changes,
 * for example when the parser finishes, as well as when the text changes.
 * @returns {import("@codemirror/state").Extension}
 */
export function bibtexDiagnostics() {
  return linter((view) => bibtexLint(view.state), {
    delay: 750,
    needsRefresh: (update) => syntaxTree(update.state) !== syntaxTree(update.startState),
  });
}
