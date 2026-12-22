import { typstLinks } from "../../prosemirror-shared/inline-scanner.js";

const run = /https?:\/\/[!-~]*/y;
// Typst reads an underscore between two of these as text. Scripts written without spaces do not count.
const word = String.raw`(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])[\p{Alphabetic}\p{N}]`;
const plain = `(?<=${word})_(?=${word})`, plainUnderscore = new RegExp(plain, "uy");
// Markup in prose, plain characters in a bare link.
const markup = new RegExp(String.raw`[#$*@~[\]]|\/[/*]|--|-\?|\.{3}|(?!${plain})_`, "gu");

/** Whether the underscore at `at` is inside a Typst word, where it neither opens nor closes emphasis. */
export function typstPlainUnderscore(source, at) {
  plainUnderscore.lastIndex = at;
  return plainUnderscore.test(source);
}

/** End of the bare link that starts at `from`. Typst reads all of it as literal text. */
export function typstLinkEnd(source, from, limit) {
  if (source[from] !== "h") return null;
  run.lastIndex = from;
  const link = typstLinks((run.exec(source)?.[0] ?? "").slice(0, limit - from))[0];
  return link ? from + link.to : null;
}

/** A test for the offsets of one line that a bare link holds after its first character. */
export function typstLinkTest(line) {
  const links = typstLinks(line);
  return at => links.some(link => link.from < at && at < link.to);
}

/** Whether a plan moves markup that it does not touch into or out of a bare link. */
export function movesTypstMarkup(source, plan) {
  const { from } = plan.changes[0], { to } = plan.changes.at(-1), newline = source.indexOf("\n", to);
  const head = source.slice(source.lastIndexOf("\n", from - 1) + 1, from), tail = source.slice(to, newline < 0 ? source.length : newline);
  const lines = [source.slice(from, to), plan.source.slice(from, plan.source.length - source.length + to)].map(middle =>
    ({ line: head + middle + tail, end: head.length + middle.length, linked: typstLinkTest(head + middle + tail) }));
  return lines.some(({ line, end, linked }, index) => [...line.matchAll(markup)].some(({ 0: token, index: at }) => {
    const other = lines[1 - index];
    return (at + token.length <= head.length || at >= end) && linked(at) !== other.linked(at < end ? at : at - end + other.end);
  }));
}
