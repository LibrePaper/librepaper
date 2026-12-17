import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const basic = `<div id="intro" class="note">

Native div with *Markdown* inside.

</div>

After the div.
`;

const markdownAttribute = `<div class="box" markdown="1">

Markdown inside a *raw* wrapper.

</div>
`;

const nested = `<div id="outer" class="note">

Outer text.

<div class="inner">

Inner text.

</div>

</div>
`;

const fencedDiv = `<div class="box">

\`\`\`html
</div>
\`\`\`

Text after the code.

</div>
`;

const fallbacks = {
  rawOnly: `<div class="raw-block">Raw HTML only.</div>\n`,
  missingClose: `<div id="intro" class="note">

Native div with *Markdown* inside.
`,
  malformedOpening: `<div id="intro class="note">

Native div with *Markdown* inside.

</div>
`,
  textAfterClose: `<div id="intro">

Native div with *Markdown* inside.

</div>
Directly after the div.
`,
  noBlankLines: `<div id="intro" class="note">
Native div with *Markdown* inside.
</div>
`,
};

const customHtml = `<div class="custom-html">
  <p>Raw HTML content.</p>
</div>
`;

function parsed(source, format) {
  const json = parse(source, format);
  const doc = schema.nodeFromJSON(json);
  return { doc, map: createPositionMap(doc, source, format) };
}

function childTypes(node) {
  const types = [];
  node.forEach(child => types.push(child.type.name));
  return types;
}

function nativeDivs(doc) {
  const found = [];
  doc.descendants(node => {
    if (node.type.name === "container" && node.attrs.environment === "native-div") found.push(node);
  });
  return found;
}

function edit(source, format, beforeText, afterText) {
  const context = parsed(source, format);
  let range = null;
  context.doc.descendants((node, pos) => {
    if (!range && node.isText) {
      const offset = node.text.indexOf(beforeText);
      if (offset >= 0) range = { from: pos + offset, to: pos + offset + beforeText.length };
    }
  });
  assert.ok(range, `expected directly editable text ${JSON.stringify(beforeText)}`);
  const before = EditorState.create({ schema, doc: context.doc });
  const tr = before.tr.insertText(afterText, range.from, range.to);
  return planTransaction({
    before,
    after: before.apply(tr),
    source,
    format,
    map: context.map,
    transactions: [tr],
  });
}

// A live editing session: the state is kept as the editor keeps it, and each
// position map is rebuilt from a fresh parse of the new source.
function session(source, format) {
  let text = source;
  let state = EditorState.create({ schema, doc: schema.nodeFromJSON(parse(text, format)) });
  let map = createPositionMap(state.doc, text, format);
  return {
    get text() { return text; },
    edit(beforeText, afterText) {
      let range = null;
      state.doc.descendants((node, pos) => {
        if (!range && node.isText) {
          const offset = node.text.indexOf(beforeText);
          if (offset >= 0) range = { from: pos + offset, to: pos + offset + beforeText.length };
        }
      });
      assert.ok(range, `expected directly editable text ${JSON.stringify(beforeText)}`);
      const tr = state.tr.insertText(afterText, range.from, range.to);
      const after = state.apply(tr);
      const result = planTransaction({ before: state, after, source: text, format, map, transactions: [tr] });
      text = result.source;
      state = after;
      map = createPositionMap(schema.nodeFromJSON(parse(text, format)), text, format);
      return text;
    },
  };
}

// Force the block renderer rather than the unchanged-source shortcut.
function rendered(source, format) {
  const json = parse(source, format);
  json.attrs = { ...json.attrs, source: null };
  return serialize(json, format);
}

test("native div content is an editable container for Markdown and Quarto", () => {
  for (const format of ["markdown", "quarto"]) {
    const { doc } = parsed(basic, format);
    const [div] = nativeDivs(doc);
    assert.ok(div, `${format}: the div is a container`);
    assert.equal(div.textContent, "Native div with Markdown inside.");
    assert.equal(div.child(0).type.name, "paragraph", `${format}: body parses as Markdown blocks`);
    const changed = edit(basic, format, "Native div", "Editable div");
    assert.equal(changed.source, basic.replace("Native div", "Editable div"), `${format}: only the edited range changes`);
    assert.equal(serialize(parse(changed.source, format), format), changed.source, `${format}: reparse keeps the edit`);
  }
});

test("tags, attributes, blank lines and the closing tag stay byte-exact", () => {
  for (const source of [basic, markdownAttribute, nested, fencedDiv]) {
    assert.equal(rendered(source, "markdown"), source, "unedited native div round-trips through the renderer");
  }
  const changed = edit(markdownAttribute, "markdown", "Markdown inside", "Markdown within");
  assert.equal(changed.source, markdownAttribute.replace("Markdown inside", "Markdown within"));
  assert.match(changed.source, /^<div class="box" markdown="1">\n\n/);
  assert.match(changed.source, /\n\n<\/div>\n$/);
});

test("the container never carries source attributes into the editor DOM", () => {
  const { doc } = parsed(basic, "markdown");
  const [div] = nativeDivs(doc);
  const dom = JSON.stringify(nodeSpecs.container.toDOM(div));
  assert.doesNotMatch(dom, /intro|note|style|onclick|id=/);
});

test("nested native divs are matched by depth", () => {
  const { doc } = parsed(nested, "markdown");
  const [outer] = nativeDivs(doc);
  assert.ok(outer, "outer div is a container");
  const inner = nativeDivs(doc)[1];
  assert.ok(inner, "inner div is a nested container");
  assert.equal(inner.textContent, "Inner text.");
  const changed = edit(nested, "markdown", "Inner text", "Deep text");
  assert.equal(changed.source, nested.replace("Inner text", "Deep text"));
  assert.equal(rendered(nested, "markdown"), nested);
});

test("a closing div inside a code fence does not end the native div", () => {
  const { doc } = parsed(fencedDiv, "markdown");
  const [div] = nativeDivs(doc);
  assert.ok(div, "the div is a container");
  assert.match(div.child(0).attrs.value, /<\/div>/, "the fenced code keeps its raw source");
  const changed = edit(fencedDiv, "markdown", "Text after the code", "Text edited");
  assert.equal(changed.source, fencedDiv.replace("Text after the code", "Text edited"));
});

test("unsupported native divs fall back to exact source with no container", () => {
  for (const [name, source] of Object.entries(fallbacks)) {
    let doc;
    assert.doesNotThrow(() => { doc = parsed(source, "markdown").doc; }, name);
    assert.equal(nativeDivs(doc).length, 0, `${name}: no native-div container`);
    assert.equal(rendered(source, "markdown"), source, `${name}: exact round trip`);
  }
});

test("Quarto custom-html example without blank lines keeps its raw behaviour", () => {
  const { doc } = parsed(customHtml, "quarto");
  assert.equal(nativeDivs(doc).length, 0, "no native-div container");
  assert.equal(rendered(customHtml, "quarto"), customHtml);
});

const BT = "`";

test("a complete one-line div inside a native div is an exact raw block beside editable blocks", () => {
  const source = `<div class="o">

<div class="i">Raw</div>

# Heading

</div>
`;
  const { doc } = parsed(source, "markdown");
  const [outer] = nativeDivs(doc);
  assert.ok(outer, "the outer div is still a container");
  assert.deepEqual(childTypes(outer), ["raw_block", "heading"]);
  assert.equal(rendered(source, "markdown"), source);
  const changed = edit(source, "markdown", "Heading", "Intro");
  assert.equal(changed.source, source.replace("Heading", "Intro"));
  assert.equal(rendered(changed.source, "markdown"), changed.source);
});

test("inline code and an escaped typed div inside a native div survive two consecutive edits", () => {
  const source = `<div class="box">\n\nUse ${BT}<div></div>${BT} in code and \\<div\\> escaped.\n\nSecond paragraph.\n\n</div>\n`;
  const live = session(source, "markdown");
  live.edit("Second paragraph.", "Edited paragraph.");
  assert.equal(live.text, source.replace("Second paragraph.", "Edited paragraph."));
  live.edit("escaped", "kept");
  const expected = source.replace("Second paragraph.", "Edited paragraph.").replace("escaped", "kept");
  assert.equal(live.text, expected);
  assert.equal(rendered(expected, "markdown"), expected);
  assert.equal(nativeDivs(parsed(expected, "markdown").doc).length, 1, "the div stays a container");
});

test("an empty references-style div keeps the splitting it had before", () => {
  const source = `<div id="refs">\n\n</div>\n`;
  const { doc } = parsed(source, "markdown");
  assert.equal(nativeDivs(doc).length, 0, "no native-div container");
  assert.deepEqual(childTypes(doc), ["paragraph", "paragraph"]);
  assert.equal(rendered(source, "markdown"), source);
});

test("a native div after a list does not make the following indented code a paragraph", () => {
  const source = `- a\n<div class="n">\n\nNative.\n\n</div>\n\n    code line\n`;
  const { doc } = parsed(source, "markdown");
  assert.equal(nativeDivs(doc).length, 1);
  assert.equal(doc.lastChild.type.name, "raw_block");
  assert.equal(doc.lastChild.attrs.value, "    code line\n");
  assert.equal(rendered(source, "markdown"), source);
  const changed = edit(source, "markdown", "Native.", "Edited.");
  assert.equal(changed.source, source.replace("Native.", "Edited."));
});

test("a native div keeps CRLF line endings through an edit", () => {
  const source = `<div id="intro" class="note">\r\n\r\nNative div with *Markdown* inside.\r\n\r\n</div>\r\n\r\nAfter the div.\r\n`;
  assert.equal(nativeDivs(parsed(source, "markdown").doc).length, 1);
  const changed = edit(source, "markdown", "Native div", "Editable div");
  assert.equal(changed.source, source.replace("Native div", "Editable div"));
});

test("a native div inside a fenced div is editable", () => {
  const source = `::: {.box}\n\n<div id="n">\n\nInside *fence*.\n\n</div>\n\n:::\n`;
  const { doc } = parsed(source, "markdown");
  const [div] = nativeDivs(doc);
  assert.ok(div, "the nested native div is a container");
  assert.equal(div.textContent, "Inside fence.");
  assert.equal(rendered(source, "markdown"), source);
  const changed = edit(source, "markdown", "Inside", "Within");
  assert.equal(changed.source, source.replace("Inside", "Within"));
});

test("a nested multi-line div stays one raw block between editable paragraphs", () => {
  const source = `<div class="outer">\n\nBefore text.\n\n<div class="n">\nLine one.\nLine two.\n</div>\n\nAfter text.\n\n</div>\n`;
  for (const format of ["markdown", "quarto"]) {
    const { doc } = parsed(source, format);
    const [outer] = nativeDivs(doc);
    assert.ok(outer, `${format}: the outer div is a container`);
    assert.deepEqual(childTypes(outer), ["paragraph", "raw_block", "paragraph"], format);
    assert.equal(rendered(source, format), source, format);
    const live = session(source, format);
    live.edit("Before text.", "Before edited.");
    live.edit("After text.", "After edited.");
    const expected = source.replace("Before text.", "Before edited.").replace("After text.", "After edited.");
    assert.equal(live.text, expected, format);
    assert.equal(rendered(expected, format), expected, format);
  }
});

test("two nested divs with prose between them keep the prose editable", () => {
  const source = `<div class="outer">\n\n<div class="a">\nFirst.\n</div>\nProse between.\n<div class="b">\nSecond.\n</div>\n\nAfter prose.\n\n</div>\n`;
  const { doc } = parsed(source, "markdown");
  assert.equal(nativeDivs(doc).length, 1, "the outer div is a container");
  assert.equal(rendered(source, "markdown"), source);
  const changed = edit(source, "markdown", "Prose between.", "Prose edited.");
  assert.equal(changed.source, source.replace("Prose between.", "Prose edited."));
});
