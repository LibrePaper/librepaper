import assert from "node:assert/strict";
import test from "node:test";
import { parseMarkdown, serializeMarkdown } from "../../web/src/lib/prosemirror/markdown.js";

for (const format of ["markdown", "quarto"]) {
  test(`${format} inline images stay protected while surrounding prose remains editable`, () => {
    const image = '![alt [detail]](img/plot(1).png "A title"){#plot width=80%}';
    const source = `Before image, ${image}, after image.\n`;
    const doc = parseMarkdown(source, format);
    const paragraph = doc.content[0];
    const token = paragraph.content.find(item => item.type === "raw_inline" && item.attrs.value === image);
    assert.ok(token);
    assert.equal(paragraph.content.filter(item => item.type === "text").map(item => item.text).join(""), "Before image, , after image.");
    assert.equal(serializeMarkdown(doc, format), source);

    const before = paragraph.content.find(item => item.type === "text" && item.text.includes("Before"));
    before.text = before.text.replace("Before", "Earlier");
    assert.equal(serializeMarkdown(doc, format), source.replace("Before", "Earlier"));
  });

  test(`${format} code and standalone figures do not become inline image atoms`, () => {
    const inline = '`![code](img/code.png)` and \\![escaped](img/no.png).';
    const doc = parseMarkdown(inline, format);
    assert.equal(doc.content[0].content.filter(item => item.type === "raw_inline" && item.attrs.value.startsWith("![")).length, 0);
    const standalone = "![Block caption](img/block.png)\n";
    const block = parseMarkdown(standalone, format);
    assert.equal(block.content[0].type, "figure");
    assert.equal(serializeMarkdown(block, format), standalone);
  });
}
