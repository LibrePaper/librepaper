/** Detect an open fence or inline code span in the source before the cursor.
 * @param {string} text
 * @param {number} position
 */
export function inMarkdownCode(text, position) {
  const before = text.slice(0, position);
  let fence = null;
  for (const line of before.split("\n")) {
    const match = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!match) continue;
    if (!fence) fence = { marker: match[1][0], length: match[1].length };
    else if (match[1][0] === fence.marker && match[1].length >= fence.length && !match[2].trim()) fence = null;
  }
  if (fence) return true;
  const line = before.slice(before.lastIndexOf("\n") + 1);
  let ticks = 0;
  for (const match of line.matchAll(/`+/g)) {
    const prefix = line.slice(0, match.index);
    if ((prefix.match(/\\+$/)?.[0].length || 0) % 2) continue;
    if (!ticks) ticks = match[0].length;
    else if (ticks === match[0].length) ticks = 0;
  }
  return ticks > 0;
}
