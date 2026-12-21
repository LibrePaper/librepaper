import assert from "node:assert/strict";
import test from "node:test";
import { sourceRange } from "../../web/tests/fixtures/legacy-visual/clipboard.js";
import { planEdit, planSpan } from "../../web/src/lib/prosemirror-v2/model.js";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { projection } from "../../web/tests/fixtures/legacy-visual/projection.js";
import { searchMatches } from "../../web/src/lib/prosemirror-shared/search.js";

const keys = "Press [Ctrl]{.kbd}+[C]{.kbd} to copy.";
const items = blocks => blocks.flatMap(block => block.kind === "opaque" ? [block] : [...(block.inline || []), ...items(block.children || [])]);
/** Visible text, with protected objects in double brackets. */
const shown = (source, format) => items(parseDocument(source, format).blocks)
  .map(item => item.kind === "opaque" ? `⟦${item.text}⟧` : item.value ?? item.text).join("");
/** One broken bar in `marked` is the caret, two are a selection inside one field. */
function edit(marked, op, format) {
  const [head, selected, tail] = marked.split("¦"), source = marked.replaceAll("¦", "");
  const from = head.length, to = tail === undefined ? from : from + selected.length;
  const snapshot = parseDocument(source, format);
  const field = snapshot.fields.find(field => field.value == null && field.from <= from && to <= field.to);
  assert.equal(Boolean(field), true, `${marked}: the target is editable`);
  return planEdit(snapshot, { id: field.id, from: from - field.from, to: to - field.from, ...(typeof op === "string" ? { kind: "replace", text: op } : op) });
}

for (const format of ["markdown", "quarto"]) {
  const accepts = (marked, op, expected, visible) => {
    assert.equal(edit(marked, op, format)?.source, expected, marked);
    if (visible != null) assert.equal(shown(expected, format), visible, marked);
  };
  const refuses = (marked, op) => assert.equal(edit(marked, op, format), null, marked);

  test(`${format}: the label of a bracketed span is plain editable text`, () => {
    for (const [before, label, attributes, after] of [
      ["The ", "important words", '{.keyword lang="en"}', " stand out."], ["An identifier form: ", "anchor text", "{#target}", "."],
      ["The ", "National Science Foundation", "{.smallcaps}", " funded the work."], ["This phrase is ", "underlined", "{.underline}", " in the output."],
      ["Note that ", "this part", "{.mark}", " is highlighted."], ["Read the ", "interactive version", '{.content-visible when-format="html"}', " online."],
      ["See ", "a", "{.a .b #id k=v}", " now."], ["See ", "a", `{.x k="} ]" l='{'}`, " now."],
    ]) {
      const source = `${before}[${label}]${attributes}${after}`;
      assert.equal(shown(source, format), before + label + after);
      assert.deepEqual(parseDocument(source, format).fields.map(field => [field.text, field.marks]), [[before, []], [label, []], [after, []]]);
      accepts(`${before}[¦${label}¦]${attributes}${after}`, "New text", `${before}[New text]${attributes}${after}`, `${before}New text${after}`);
    }
  });
  test(`${format}: adjacent keyboard spans hide only their brackets and attributes`, () => {
    assert.equal(shown(keys, format), "Press Ctrl+C to copy.");
    const hidden = []; let at = 0;
    for (const { from, to } of items(parseDocument(keys, format).blocks)) { if (from > at) hidden.push(keys.slice(at, from)); at = to; }
    assert.deepEqual([...hidden, keys.slice(at)], ["[", "]{.kbd}", "[", "]{.kbd}", ""]);
  });
  test(`${format}: other brackets and braces keep their reading`, () => {
    for (const [source, visible] of [
      ["See [a]{} now", "See ⟦[a]⟧⟦{}⟧ now"], ["See [a]{text} now", "See ⟦[a]⟧⟦{text}⟧ now"], ["See [a]{=html} now", "See ⟦[a]⟧⟦{=html}⟧ now"],
      ["See [a]{{< meta x >}} now", "See ⟦[a]⟧⟦{{< meta x >}}⟧ now"], ["See [a] {.x} now", "See ⟦[a]⟧  now"], ["See []{#a} now", "See ⟦[]⟧ now"],
      ["See ^[note]{.x} now", "See ⟦^[note]⟧ now"], ["See [^1]{.x} now", "See ⟦[^1]⟧ now"], ["See [@key] now", "See ⟦[@key]⟧ now"],
      ["See [see @key]{.x} now", "See ⟦[see @key]⟧ now"], ["- [ ] todo", "todo"], ["See \\[a]{.x} now", "See [a] now"],
    ]) assert.equal(shown(source, format), visible);
    for (const source of ["See [a](b){.c} now", "See [a][b]{.c} now"]) {
      const { fields } = parseDocument(source, format);
      assert.equal(shown(source, format), "See a now");
      assert.deepEqual(fields.map(field => [field.extents.some(extent => extent.link), field.extents.some(extent => !extent.mark && !extent.link)]), [[false, false], [true, false], [false, false]]);
    }
  });
  test(`${format}: markup inside a label is read as usual`, () => {
    const source = "See [a **b** `c` $d$ [e](u) [f]{.y} \\] g]{.x} end.";
    assert.equal(shown(source, format), "See a b c ⟦$d$⟧ e f ] g end.");
    assert.deepEqual(parseDocument(source, format).fields.filter(field => field.marks.length).map(field => [field.text, field.marks]), [["b", ["strong"]], ["c", ["code"]]]);
    accepts("See [a [f¦]{.y} g]{.x} end.", "k", "See [a [fk]{.y} g]{.x} end.");
    refuses("See [a [¦f]{.y} g]{.x} end.", "@");
  });
  test(`${format}: typing stays inside the label and keeps the span`, () => {
    accepts("Press [¦Ctrl]{.kbd} now.", "x", "Press [xCtrl]{.kbd} now.", "Press xCtrl now.");
    accepts("Press [Ctrl¦]{.kbd} now.", "x", "Press [Ctrlx]{.kbd} now.", "Press Ctrlx now.");
    for (const text of ["]", "[", "{", "}", "\\", "`", "$", "*"]) {
      accepts("Press [Ct¦rl]{.kbd} now.", text, `Press [Ct\\${text}rl]{.kbd} now.`, `Press Ct${text}rl now.`);
      accepts("Press [Ctrl¦]{.kbd} now.", text, `Press [Ctrl\\${text}]{.kbd} now.`, `Press Ctrl${text} now.`);
    }
    for (const text of ["^", "@"]) refuses("Press [¦Ctrl]{.kbd} now.", text);
  });
  test(`${format}: a label is never emptied or cut`, () => {
    refuses("Press [¦Ctrl¦]{.kbd} now.", "");
    refuses("Press [**¦Ctrl¦**]{.kbd} now.", "");
    accepts("Press [¦Ctrl¦]{.kbd} now.", "Alt", "Press [Alt]{.kbd} now.");
    refuses("Press [Ct¦rl]{.kbd} now.", "x\ny");
    for (const label of ["¦small caps", "small¦ caps", "small caps¦"]) {
      for (const around of [["See ", " now."], ["See **a ", " b** now."], ["", ""], ["- ", ""], ["- See ", " now."]]) {
        refuses(around.join(`[${label}]{.smallcaps}`), { kind: "split" });
      }
    }
    for (const token of ["~~", "=="]) refuses(`See ${token}ol¦d${token} now.`, { kind: "split" });
  });
  test(`${format}: paragraphs that start or end with a span still split and join`, () => {
    accepts("[Ctrl]{.kbd} to¦ copy.", { kind: "split" }, "[Ctrl]{.kbd} to\n\n copy.");
    accepts("Press ¦[Ctrl]{.kbd}", { kind: "split" }, "Press \n\n[Ctrl]{.kbd}");
    accepts("Press **bo¦ld** [Ctrl]{.kbd}", { kind: "split" }, "Press **bo**\n\n**ld** [Ctrl]{.kbd}");
    accepts("One [a]{.x}\n\n¦Two.", { kind: "join" }, "One [a]{.x}Two.", "One aTwo.");
  });
  test(`${format}: bold goes inside the brackets`, () => {
    const strong = { kind: "mark", mark: "strong" };
    accepts("Press [C¦tr¦l]{.kbd} now.", strong, "Press [C**tr**l]{.kbd} now.", "Press Ctrl now.");
    accepts("Press [¦Ctrl¦]{.kbd} now.", strong, "Press [**Ctrl**]{.kbd} now.", "Press Ctrl now.");
    accepts("Press [**¦Ctrl¦**]{.kbd} now.", strong, "Press [Ctrl]{.kbd} now.", "Press Ctrl now.");
  });
  test(`${format}: an edit beside brackets does not make a span or a note`, () => {
    refuses("See [a]¦ ¦{.x} now", "");
    refuses("See [a]¦x¦{.x} now", "");
    accepts("See [a]¦ ¦b now", "", "See [a]b now");
    accepts("See [a]¦ now", "{.x}", "See [a]\\{.x\\} now", "See ⟦[a]⟧{.x} now");
    for (const text of ["^", "!"]) accepts("See ¦[a]{.x} now", text, `See \\${text}[a]{.x} now`, `See ${text}a now`);
  });
  test(`${format}: spans work in headings, items and table cells`, () => {
    accepts("# See [a¦]{.x} now {#id}", "z", "# See [az]{.x} now {#id}", "See az now ");
    accepts("- See [a¦]{.x} now", "z", "- See [az]{.x} now", "See az now");
    accepts("| A | B |\n|---|---|\n| [a¦]{.x} | [c]{.y} |", "z", "| A | B |\n|---|---|\n| [az]{.x} | [c]{.y} |", "ABazc");
    const rule = "+-----------+----+";
    accepts(`${rule}\n| [a¦]{.x}   | b  |\n${rule}`, "z", `${rule}\n| [az]{.x}  | b  |\n${rule}`, "azb");
  });
  test(`${format}: search crosses span edges and copying keeps spans whole`, () => {
    const snapshot = parseDocument(keys, format), { doc } = projection(snapshot);
    assert.deepEqual(searchMatches(doc, "trl+c").map(({ from, to }) => doc.textBetween(from, to)), ["trl+C"]);
    const pieces = (first, last) => {
      const from = keys.indexOf(first), to = keys.indexOf(last, from) + last.length;
      return items(snapshot.blocks).filter(item => Math.max(from, item.from) < Math.min(to, item.to))
        .map(item => ({ id: item.id, from: Math.max(from, item.from) - item.from, to: Math.min(to, item.to) - item.from }));
    };
    for (const [first, last, expected] of [
      ["tr", "tr", "tr"], ["Ctrl", "Ctrl", "Ctrl"], ["ss ", "Ct", "ss [Ctrl]{.kbd}"], ["trl", "+", "[Ctrl]{.kbd}+"],
      ["trl", "C]", "[Ctrl]{.kbd}+[C]{.kbd}"],
    ]) {
      const range = sourceRange(snapshot, pieces(first, last));
      assert.equal(keys.slice(range.from, range.to), expected, `${first}..${last}`);
    }
    assert.equal(planSpan(snapshot, { pieces: pieces("trl", "C]"), text: "x" }), null);
  });
}
test("a span in a Quarto cell caption keeps the caption's quoting", () => {
  const cell = label => `\`\`\`{r}\n#| fig-cap: "Press [${label}]{.kbd} now"\nplot(1)\n\`\`\``;
  assert.equal(edit(cell("Ctrl¦"), "x", "quarto")?.source, cell("Ctrlx"));
  assert.equal(edit(cell("Ct¦rl"), "]", "quarto"), null);
  assert.equal(edit(cell("¦Ctrl¦"), "", "quarto"), null);
});
