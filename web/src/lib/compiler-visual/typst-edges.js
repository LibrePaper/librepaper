import { typstTokenAt } from "../prosemirror-v2/typst.js";
import { TooDeep } from "../prosemirror-v2/typsttable.js";
import { mathPositions } from "./math.js";

function callAt(source, start) {
  if (source[start] !== "#" || !/^#[\p{ID_Start}_][\p{ID_Continue}-]*(?:\.[\p{ID_Start}_][\p{ID_Continue}-]*)*[(\[]/u.test(source.slice(start))) return null;
  const token = typstTokenAt(source, start, source.length);
  return token?.kind === "opaque" && [")", "]"].includes(source[token.to - 1]) ? token : null;
}

// A custom call may produce no transformed span at all. A unique literal
// immediately inside its first bracket identifies the opening of a standalone
// call. Attach the pencil to that run without unlocking any repeated body.
export function typstCallTargets(project, runs) {
  const targets = new Map();
  const file = project.active ?? project.main;
  if (!/\.typ$/i.test(file)) return targets;
  const source = project.texts[file];
  for (const [node, entries] of runs) for (const run of entries) {
    if (run.file !== file || !run.editable || run.inlineCode || source[run.from - 1] !== "[") continue;
    const line = source.lastIndexOf("\n", run.from - 1) + 1;
    const prefix = source.slice(line, run.from - 1).trimStart();
    if (!prefix.startsWith("#") || prefix.includes("[")) continue;
    const from = run.from - 1 - prefix.length;
    try {
      const token = callAt(source, from);
      if (!token || token.to <= run.to || source[token.to - 1] !== "]") continue;
      const target = { file, from, to: token.to, start: run.start,
        raw: source.slice(from, token.to), sourceObject: "typst-call" };
      if (!targets.has(node)) targets.set(node, []);
      targets.get(node).push(target);
    } catch (error) {
      if (!(error instanceof TooDeep)) throw error;
    }
  }
  return targets;
}

// Only characters typed consecutively after a fresh hash can promote
// escaped prose to code. The scanner identifies the outer closing paren,
// then the host verifies the entire document with the compiler.
export function typedCall(previous, from, insert) {
  if (insert === "\\#") return { start: from, next: from + 2, body: "", complete: false };
  if (!previous || previous.next !== from) return null;
  if (previous.complete) return { ...previous, next: from + insert.length };
  if (!/^[\p{ID_Continue}_.()-]$/u.test(insert)) return null;
  const body = previous.body + insert;
  const complete = insert === ")" && callAt("#" + body, 0)?.to === body.length + 1;
  return { ...previous, next: from + insert.length, body, complete };
}

// Typst locates the expression after the markup hash. Include the hash
// in the overlay only when the complete call ends at the reported offset.
export function typstCallRange(jump, project, callOnly = false) {
  if (!/\.typ$/i.test(jump.file)) return callOnly ? null : jump;
  const source = project.texts[jump.file];
  const from = jump.from - 1;
  if (source && callAt(source, from)?.to === jump.to) return { ...jump, from };
  if (!callOnly || (source && callAt(source, jump.from)?.to === jump.to)) return jump;
  return null;
}

// Only the two outer edges of a verified call belong to the surrounding
// markup. Its generated text stays locked. Empty calls have one caret
// position, which remains after the call.
export function typstEdges(doc, runs, project) {
  const edges = new Map();
  const file = project.active ?? project.main;
  if (file !== project.main || !/\.typ$/i.test(file)) return edges;
  const source = project.texts[file];
  const position = mathPositions(project);
  const seen = new Map();
  const starts = new Map();
  for (const entries of runs.values()) {
    for (const run of entries) {
      if (run.file === file && run.origin === "transformed")
        starts.set(run.from, starts.has(run.from) ? null : run);
    }
  }
  for (const p of doc.querySelectorAll("body > p")) {
    let first = p.firstChild;
    while (first?.nodeName === "SPAN") first = first.firstChild;
    const leading = runs.get(first)?.[0];
    if (leading?.start === 0 && starts.get(leading.from) === leading) {
      const before = leading.from - 1;
      if (callAt(source, before)?.to === leading.to &&
          !source.slice(source.lastIndexOf("\n", before - 1) + 1, before).trim())
        edges.set(p, { before });
    }
    let node = p.lastChild;
    while (node?.nodeName === "SPAN") node = node.lastChild;
    const last = runs.get(node)?.at(-1);
    let start, end;
    if (!p.textContent && !p.children.length) {
      // A standalone call returning empty text leaves a stamped, empty p.
      const span = position(p);
      if (!span) continue;
      start = span.from - 1;
      end = span.to;
    } else if (last?.file === file && last.end === node.length) {
      // Typst's transformed text span excludes the leading hash. An inline
      // call returning nothing has only the preceding literal as its anchor.
      if (last.origin === "transformed") {
        start = last.from - 1;
        end = last.to;
      } else if (last.editable) start = last.to;
      else continue;
    } else continue;
    const token = callAt(source, start);
    if (!token || (end != null && end !== token.to) ||
        !/^[ \t]*(?:[\r\n]|$)/.test(source.slice(token.to))) continue;
    if (seen.has(start)) edges.delete(seen.get(start));
    else {
      seen.set(start, p);
      edges.set(p, { ...edges.get(p), after: token.to });
    }
  }
  return edges;
}
