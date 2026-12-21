import assert from "node:assert/strict";
import test from "node:test";
import { createRichClipboard, selectedClipboardText, sourceRange } from "../../web/tests/fixtures/legacy-visual/clipboard.js";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
const styles = { latex: [String.raw`\textbf{`, "}", String.raw`\emph{`, "}"], typst: ["*", "*", "_", "_"], markdown: ["**", "**", "_", "_"], quarto: ["**", "**", "_", "_"] };
function copy(clipboard, parsed, from, to) {
  const pieces = parsed.fields.filter(field => field.from < to && field.to > from).map(field => ({ id: field.id, from: Math.max(from, field.from) - field.from, to: Math.min(to, field.to) - field.from }));
  const range = sourceRange(parsed, pieces), text = selectedClipboardText(parsed, pieces, range) ?? parsed.source.slice(range.from, range.to);
  return { text, token: clipboard.copy(parsed, pieces, text) };
}
for (const [format, [bo, bc, eo, ec]] of Object.entries(styles)) {
  test(`${format}: trusted mixed strong/em fragments paste exact native spelling`, () => {
    const rich = `plain ${bo}bold${bc} and ${eo}emphasis${ec}`, source = `Copy ${rich} end.\n\nDestination: `;
    const parsed = parseDocument(source, format), clipboard = createRichClipboard(), from = source.indexOf(rich);
    const payload = copy(clipboard, parsed, from, from + rich.length);
    assert.ok(payload.token);
    assert.equal(payload.text, rich, "plain clipboard bytes unchanged");
    const target = parsed.fields.find(field => field.text === "Destination: ");
    const plan = clipboard.paste(parsed, target, target.text.length, target.text.length, payload.text, payload.token);
    assert.equal(plan?.source, source + rich);
    const fresh = parseDocument(plan.source, format);
    assert.equal(fresh.fields.filter(field => field.text === "bold" && field.marks.includes("strong")).length, 2);
    assert.equal(fresh.fields.filter(field => field.text === "emphasis" && field.marks.includes("em")).length, 2);
    assert.equal(clipboard.paste(parsed, target, 0, 0, payload.text, "external-token"), null);
    assert.equal(createRichClipboard().paste(parsed, target, 0, 0, payload.text, payload.token), null);
    assert.equal(clipboard.paste(parsed, target, 0, 0, "external source", payload.token), null);
  });
  test(`${format}: partial nested style copy retains styles only in private metadata`, () => {
    const wrapped = `${bo}${eo}bold${ec}${bc}`, source = `Copy ${wrapped}.\n\nDestination: `;
    const parsed = parseDocument(source, format), clipboard = createRichClipboard(), from = source.indexOf("bold") + 1;
    const payload = copy(clipboard, parsed, from, from + 2);
    assert.equal(payload.text, "ol");
    assert.ok(payload.token);
    const target = parsed.fields.find(field => field.text === "Destination: ");
    const plan = clipboard.paste(parsed, target, target.text.length, target.text.length, payload.text, payload.token);
    assert.equal(plan?.source, source + `${bo}${eo}ol${ec}${bc}`);
  });
}
test("opaque syntax and non-prose targets never become trusted rich fragments", () => {
  const clipboard = createRichClipboard();
  for (const [source, format] of [["# Heading", "markdown"], ['---\ntitle: "Title"\n---', "quarto"], ["Before <!-- hidden --> after.", "markdown"]]) {
    const parsed = parseDocument(source, format), pieces = parsed.fields.map(field => ({ id: field.id, from: 0, to: field.text.length })).filter(piece => piece.to);
    if (!pieces.length) continue;
    const range = sourceRange(parsed, pieces);
    assert.equal(clipboard.copy(parsed, pieces, source.slice(range.from, range.to)), null);
  }
  const parsed = parseDocument("**Bold**\n\nDestination.", "markdown"), payload = copy(clipboard, parsed, 2, 6);
  const bold = parsed.fields.find(field => field.text === "Bold");
  assert.equal(clipboard.paste(parsed, bold, 0, 0, payload.text, payload.token), null);
});

test("plain copies do not acquire trusted native insertion metadata", () => {
  const clipboard = createRichClipboard(), parsed = parseDocument("foo_bar\n\nDestination.", "markdown");
  const payload = copy(clipboard, parsed, 0, 7);
  assert.equal(payload.text, "foo_bar");
  assert.equal(payload.token, null);
});

test("clipped styled copies exclude surrounding words on one or several paragraphs", () => {
  for (const gap of [" then ", "\n\n"]) {
    const source = `Copy **unselected left**${gap}_right unselected_ away.\n\nDestination: `;
    const parsed = parseDocument(source, "markdown"), clipboard = createRichClipboard();
    const from = source.indexOf("left"), to = source.indexOf("right") + "right".length;
    const payload = copy(clipboard, parsed, from, to);
    assert.equal(payload.text, `left${gap}right`);
    assert.ok(payload.token);
    const target = parsed.fields.find(field => field.text === "Destination: ");
    const plan = clipboard.paste(parsed, target, target.text.length, target.text.length, payload.text, payload.token);
    assert.equal(plan?.source, source + `**left**${gap}_right_`);
  }
});
