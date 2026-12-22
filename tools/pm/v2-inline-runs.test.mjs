import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";

const word = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
for (const format of ["markdown", "quarto", "latex"]) {
  const latex = format === "latex", escaped = latex ? String.raw`\%\&` : String.raw`\*\_`;
  const marked = latex ? `\\textbf{${word}}` : `**${word}**`;
  const linked = latex ? `\\href{https://example.org/path}{${word}}` : `[${word}](https://example.org/path)`;
  const comment = latex ? "% hidden boundary\n" : "<!-- hidden boundary -->";
  for (const [name, middle, protectedText] of [
    ["comment", comment, "hidden boundary"], ["escapes", escaped, null],
    ["mark", marked, null], ["label", linked, "https://example.org/path"],
    ["multiline math", "$a\n+b$", "a\n+b"],
    ...(!latex ? [["multiline code", "`code\ncontinued`", "code\ncontinued"]] : []),
  ]) test(`${format}: ASCII runs stop at ${name} boundaries`, () => {
    const prefix = `${word}   `, suffix = `   ${word} end.`, source = prefix + middle + suffix;
    const { fields } = parseDocument(source, format);
    for (const field of fields) assert.equal(source.slice(field.from, field.to), field.text);
    const first = fields.find(field => field.from === 0), last = fields.find(field => field.to === source.length);
    assert.equal(first?.text, prefix);
    assert.equal(last?.text, suffix);
    if (protectedText) {
      const from = source.indexOf(protectedText), to = from + protectedText.length;
      assert.equal(fields.some(field => field.from < to && field.to > from), false);
    }
    if (name === "escapes") assert.deepEqual(fields.filter(field => field.value != null).map(field => field.value), latex ? ["%", "&"] : ["*", "_"]);
    if (name === "mark" || name === "label") {
      const from = prefix.length + middle.lastIndexOf(word), body = fields.find(field => field.from === from);
      assert.equal(body?.to, from + word.length);
      assert.equal(body?.text, word);
      assert.deepEqual(body?.marks, name === "mark" ? ["strong"] : []);
    }
  });
}

for (const nl of ["\n", "\r\n"]) for (const [open, close] of [["$", "$"], ["\\(", "\\)"]]) {
  test(`latex: wrapped ${open} protects formula but releases following text (${nl.length})`, () => {
    const source = `Before ${open}a${nl}+b${close} after.${nl}${nl}Following.`;
    const fields = parseDocument(source, "latex").fields;
    const from = source.indexOf(open), to = source.indexOf(close, from + open.length) + close.length;
    assert.equal(fields.some(field => field.from < to && field.to > from), false);
    assert.equal(fields.some(field => field.text.includes(" after.")), true);
    assert.equal(fields.some(field => field.text.includes("Following.")), true);
    const unclosed = `Before ${open}a${nl}${nl}Unrelated ${close} after.`;
    assert.equal(parseDocument(unclosed, "latex").fields.some(field => field.text.includes("Unrelated")), true);
  });
}
