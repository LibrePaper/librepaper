import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";
import { projectComments } from "../prosemirror-shared/comments.js";
import { latexDeclaration, latexInlineStart, latexTextArgument } from "../prosemirror-v2/latex.js";
import { commentIndex } from "../prosemirror-v2/parse.js";

const selectors = "cite.ltx_cite,a.ltx_href,.ltx_ref";
const declarations = /\\(?:newcommand|renewcommand|providecommand|(?:New|Renew|Provide)DocumentCommand)(?![A-Za-z@])/g;
const types = { href: "latex-href", cite: "latex-cite", ref: "latex-ref" };

function semanticKind(element) {
  if (element.matches("cite.ltx_cite")) return "cite";
  if (element.matches("a.ltx_href")) return "href";
  return "ref";
}

function commandReader(source, file) {
  const { spans: comments } = projectComments(source, "latex");
  const uncommented = (from, to) => commentIndex(comments, from, to) === comments.length;
  const macros = new Map(), definitions = [];
  for (const { index } of source.matchAll(declarations)) {
    if (!uncommented(index, index + 1) || definitions.at(-1)?.to > index) continue;
    const definition = latexDeclaration(source, index);
    if (!definition) continue;
    definitions.push({ from: index, to: definition.to });
    macros.set(definition.name, definition.arity);
  }

  const command = /\\([A-Za-z@]+)/y;
  return (from, kind, tokenEnd = null, limit = source.length) => {
    command.lastIndex = from;
    const token = command.exec(source);
    if (!token || command.lastIndex > limit || (tokenEnd != null && command.lastIndex !== tokenEnd) ||
        commentIndex(definitions, from, from + 1) < definitions.length) return null;

    let to;
    const name = token[1];
    if (kind === "href" && name === "href") {
      to = latexTextArgument(source, from, limit, macros)?.to;
    } else if ((kind === "cite" && /^cite(?:p|t)?$/.test(name)) ||
               (kind === "ref" && /^(?:ref|eqref|pageref|autoref|cref|Cref)$/.test(name))) {
      let cursor = command.lastIndex;
      if (source[cursor] === "*") cursor++;
      while (source[cursor] === "[") {
        cursor = balancedGroupEnd(source, cursor, "[", "]");
        if (cursor == null || cursor >= limit) return null;
      }
      if (source[cursor] !== "{") return null;
      const end = balancedGroupEnd(source, cursor, "{", "}");
      if (end == null || end > limit) return null;
      to = latexInlineStart(source, from, end, macros);
    } else if (kind === "macro" && macros.has(token[0])) {
      to = tokenEnd;
      const arity = macros.get(token[0]);
      if (arity === 0 && source.startsWith("{}", to)) to += 2;
      for (let arg = 0; arg < arity; arg++) {
        while (to < limit && /[ \t\r\n]/.test(source[to])) to++;
        if (source[to] !== "{") return null;
        to = balancedGroupEnd(source, to, "{", "}");
        if (to == null || to > limit) return null;
      }
    }
    if (to == null || !uncommented(from, to) ||
        (kind === "macro" && /[\[{]/.test(source[to] ?? ""))) return null;
    return { file, from, to, raw: source.slice(from, to), sourceObject: types[kind] ?? "latex-macro" };
  };
}

function adjacentLiteral(element, runs, file, source, before) {
  const node = before ? element.previousSibling : element.nextSibling;
  const entries = runs.get(node);
  const literal = run => run?.file === file && run.origin === "literal" && run.editable && !run.invocation;
  if (!before) return literal(entries?.[0]) && entries[0].start === 0 ? entries[0].from : null;
  const run = entries?.findLast(literal);
  if (!run) return null;
  if (run.end === node.length) return run.to;
  // The renderer can emit a nonbreaking space between the literal prefix
  // and a reference. Consume only the exact TeX tie at this source boundary.
  return node.data.slice(run.end) === "\u00a0" && source[run.to] === "~" ? run.to + 1 : null;
}

// Macro evidence belongs to a specific text span. Semantic inline objects
// own their element, including renderer-generated punctuation and link text.
export function latexObjects(doc, runs, project) {
  const file = project.active ?? project.main;
  const source = project.texts[file];
  const targets = new Map();
  if (!/\.tex$/i.test(project.main) || typeof source !== "string") return targets;
  const read = commandReader(source, file);
  const seenMacros = new Set(), semantic = new Map();
  for (const [node, entries] of runs) {
    const element = node.parentElement;
    if (!element || element.closest("footer.ltx_page_footer")) continue;
    const object = element.closest("cite.ltx_cite") ?? element.closest(selectors);
    for (const run of entries) {
      const loc = run.invocation;
      if (object) {
        if (!semantic.has(object)) semantic.set(object, new Map());
        if (loc) semantic.get(object).set(`${loc.file}:${loc.from}:${loc.to}`, loc);
      }
      if (loc?.file !== file || seenMacros.has(loc.from) || !node.data.slice(run.start, run.end).trim()) continue;
      const target = read(loc.from, "macro", loc.to);
      if (!target) continue;
      seenMacros.add(loc.from);
      if (!targets.has(node)) targets.set(node, []);
      targets.get(node).push({ ...target, start: run.start });
    }
  }

  for (const object of doc.querySelectorAll(selectors)) {
    if (object.parentElement.closest(selectors)) continue;
    const kind = semanticKind(object);
    const candidates = new Map();
    for (const loc of semantic.get(object)?.values() ?? []) {
      const target = loc.file === file && read(loc.from, kind, loc.to);
      if (target) candidates.set(target.from, target);
    }
    if (candidates.size === 1) {
      targets.set(object, [...candidates.values()]);
    } else if (!candidates.size && !semantic.get(object)?.size) {
      // Reference expansion can discard its invocation entirely. Accept
      // the exact gap between direct, validated literal sibling boundaries.
      const from = adjacentLiteral(object, runs, file, source, true);
      const to = adjacentLiteral(object, runs, file, source, false);
      if (from == null || to == null || from >= to) continue;
      const target = read(from, kind, null, to);
      if (target?.to === to) targets.set(object, [target]);
    }
  }
  return targets;
}
