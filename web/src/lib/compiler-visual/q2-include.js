import { resolveInclude } from "../opening.js";

/** Return unique direct include ranges keyed by their resolved target. */
export function q2IncludeJumps(project) {
  const file = project?.active ?? project?.main;
  const source = project?.texts?.[file];
  if (typeof file !== "string" || typeof source !== "string") return new Map();
  const found = new Map();
  const pattern = /\{\{<[ \t]*include[ \t]+(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s'"{}<>]+))[ \t]*>\}\}/g;
  for (const match of source.matchAll(pattern)) {
    const name = match[1] ?? match[2] ?? match[3];
    const target = name && resolveInclude("quarto", file, name, project.texts);
    if (target && target !== file) {
      const jump = {
        file,
        from: match.index,
        to: match.index + match[0].length,
        raw: match[0],
        target,
        sourceObject: "q2-include",
      };
      // The sidecar does not identify which invocation emitted a span when
      // the same file is included more than once. Suppress that ambiguity.
      found.set(target, found.has(target) ? null : jump);
    }
  }
  return found;
}
