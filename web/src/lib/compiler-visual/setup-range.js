import { latexTree, typstTree } from "../source-trees.js";

const declarations = new Set(["LetBinding", "SetRule", "ShowRule", "ModuleImport"]);

function latexBeginDocument(source) {
  const tree = latexTree(source);
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.name !== "Environment") continue;
    const begin = node.firstChild;
    if (begin?.name === "BeginEnv" && /^\\begin\s*\{\s*document\s*\}/.test(source.slice(node.from, begin.to))) {
      let to = node.from;
      while (to > 0 && (source[to - 1] === "\n" || source[to - 1] === "\r")) to--;
      return to;
    }
  }
  return null;
}

function typstSetup(source) {
  const tree = typstTree(source);
  if (!tree) return null;
  let node = tree.topNode.firstChild?.firstChild;
  let last = 0;
  while (node) {
    if (["Space", "Parbreak", "LineComment", "BlockComment"].includes(node.name)) { node = node.nextSibling; continue; }
    if (node.name !== "Hash") break;
    const command = node.nextSibling;
    if (!command || !declarations.has(command.name)) break;
    last = command.to;
    node = command.nextSibling;
    if (node?.name === "Semicolon") { last = node.to; node = node.nextSibling; }
  }
  return last ? { from: 0, to: last } : null;
}

/** Return the leading editable setup region, or null when none is present. */
export function setupRange(format, source) {
  if (typeof source !== "string") return null;
  if (format === "latex") {
    const to = latexBeginDocument(source);
    return to && source.slice(0, to).trim() ? { from: 0, to } : null;
  }
  return format === "typst" ? typstSetup(source) : null;
}
