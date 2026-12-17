import { describeInline, inlineSize } from "./ownership.js";

export function rememberInlineOwnership(owners, content, source, format) {
  let runs;
  const descriptor = {
    source, content, sourceLength: source.length, visualLength: inlineSize(content),
    get runs() { return runs ??= describeInline(source, content, format).runs; },
  };
  owners.set(content, descriptor);
  // Some block adapters filter the array without changing its inline nodes.
  // Retain provenance through that operation only when every node still matches.
  if (content[0]) owners.set(content[0], descriptor);
}
export function inlineOwnershipOf(owners, nodeOrArray) {
  const content = Array.isArray(nodeOrArray) ? nodeOrArray : nodeOrArray?.content;
  if (!content) return null;
  const descriptor = owners.get(content) ?? (content[0] && owners.get(content[0]));
  if (!descriptor || descriptor.content.length !== content.length ||
      descriptor.content.some((node, index) => node !== content[index])) return null;
  return descriptor;
}
