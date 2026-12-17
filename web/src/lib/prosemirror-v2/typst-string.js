/** Literal string content, split at the two escape spellings emitted by this codec. */
export function typstStringRuns(source, from, to) {
  if (source[from - 1] !== '"' || source[to] !== '"' || from > to) return null;
  const runs = []; let start = from;
  for (let at = from; at < to; at++) {
    if (/["\r\n]/.test(source[at])) return null;
    if (source[at] !== "\\") continue;
    if (source[at + 1] !== "\\" && source[at + 1] !== '"' || at + 1 >= to) return null;
    if (at > start) runs.push({ from: start, to: at });
    runs.push({ from: at, to: at + 2, value: source[at + 1] });
    start = ++at + 1;
  }
  if (start < to || from === to) runs.push({ from: start, to });
  return runs;
}
export function encodeTypstString(text) {
  return typeof text === "string" && !/[\r\n]/.test(text) ? text.replace(/[\\"]/g, char => "\\" + char) : null;
}
