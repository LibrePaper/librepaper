const KEY = /^(?:[\p{L}\p{N}_][\p{L}\p{N}_.-]*|"[^"]*"|'[^']*')[ \t]*:(?:[ \t]+(.*))?$/u;

/**
 * The index of the line that closes a Pandoc metadata block opened at `index`, or -1. A blank line comes before
 * it and none right after its `---`. The lines between have to read as YAML fields, so a pair of rules around
 * prose stays prose. The scan stops at the first line that is not one.
 */
export function metadataBlockEnd(lines, index) {
  const text = at => lines[at].value.replace(/\r?\n$/, "");
  if (!/^---[ \t]*$/.test(text(index)) || index && text(index - 1).trim()) return -1;
  let fields = 0, takesItems = false;
  for (let at = index + 1; at < lines.length; at++) {
    const line = text(at), field = KEY.exec(line);
    if (/^(?:---|\.\.\.)[ \t]*$/.test(line)) return fields ? at : -1;
    if (field) {
      fields++;
      takesItems = /^(?:#|$)/.test(field[1] ?? "");
    } else if (line.trim() ? !line.startsWith("#") && !(fields && line.startsWith(" ")) && !(takesItems && /^-(?: |$)/.test(line)) : at === index + 1) return -1;
  }
  return -1;
}

/**
 * Whether the paragraph at `pos`, after an edit, starts with a `---` line, so that it can now read as a metadata block.
 * A blank line comes before such a block, so this looks at the start of the paragraph only.
 */
export function touchesMetadataBlock(doc, pos) {
  const { parent } = doc.resolve(pos), first = parent.firstChild;
  if (parent.type.name !== "paragraph" || !first) return false;
  const opening = first.isText && !/\S/.test(first.text) ? parent.maybeChild(1) : first;
  return opening?.attrs.raw === "---" || first.isText && /^\s*---[ \t]*(?:\r?\n|$)/.test(first.text);
}
