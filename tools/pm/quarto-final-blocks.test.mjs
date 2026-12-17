import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

// Assertions compare strings and numbers only, never ProseMirror objects.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const format = "quarto";
const docOf = (source, kind = format) => schema.nodeFromJSON(parse(source, kind));
/** Every node with its position and its text, native value or image. */
const layout = doc => {
  const lines = [];
  doc.descendants((node, pos) => { lines.push(`${pos} ${node.type.name} ${node.isText ? node.text : node.attrs.value ?? node.attrs.src ?? ""}`); });
  return lines.join("\n");
};
/** The top-level blocks, with the environment of each container. */
const blocks = (source, kind = format) => {
  const names = [];
  docOf(source, kind).forEach(node => names.push(node.attrs.environment && node.type.name === "container" ? node.attrs.environment : node.type.name));
  return names.join(" ");
};

/** Edits planned as the editor does: the live document stays, and the map comes from a fresh parse of the saved source. */
class Session {
  constructor(source) {
    this.source = source;
    this.state = EditorState.create({ schema, doc: docOf(source) });
  }
  dispatch(build, expected) {
    const before = this.state, tr = build(before.tr), after = before.apply(tr);
    const map = createPositionMap(docOf(this.source), this.source, format);
    const plan = planTransaction({ before, after, source: this.source, format, map, transactions: [tr] });
    assert.equal(plan.reason, undefined, `the planner declined an edit of ${JSON.stringify(this.source)}`);
    assert.equal(plan.source, expected);
    this.source = plan.source;
    this.state = transactionChangesContextDefinition([tr], format) ? after.apply(applyProjectionUpdate(after.tr, docOf(plan.source))) : after;
    assert.equal(layout(this.state.doc), layout(docOf(expected)), "the view has the positions of a fresh parse");
  }
  find(matches, what) {
    let found = null;
    this.state.doc.descendants((node, pos) => { if (found == null && matches(node)) found = { node, pos }; });
    assert.equal(typeof found?.pos, "number", `${what} is in the view`);
    return found;
  }
  object(text) {
    return this.find(node => ["raw_inline", "raw_block", "figure"].includes(node.type.name) && (node.attrs.value ?? node.attrs.raw).trim() === text, text);
  }
  /** Type inside `text`, after its first two letters or at `at`. */
  type(text, inserted = "x", native = inserted, at = 2) {
    const { node, pos } = this.find(item => item.isText && item.text.includes(text), text);
    this.dispatch(tr => tr.insertText(inserted, pos + node.text.indexOf(text) + at),
      this.source.replace(text, () => text.slice(0, at) + native + text.slice(at)));
  }
  erase(text) {
    const { node, pos } = this.find(item => item.isText && item.text.includes(text), text), from = pos + node.text.indexOf(text);
    this.dispatch(tr => tr.delete(from, from + text.length), this.source.replace(text, ""));
  }
  /** Enter inside `text` at `at`, which drops the blanks there as splitParagraph in paragraphs.js does. */
  enter(text, at, expected) {
    const { node, pos } = this.find(item => item.isText && item.text.includes(text), text), offset = node.text.indexOf(text) + at;
    const blanks = /^[ \t\r\n]*/.exec(node.text.slice(offset))[0].length;
    this.dispatch(tr => (blanks ? tr.delete(pos + offset, pos + offset + blanks) : tr).split(pos + offset), expected);
  }
  remove(text, expected) {
    const { node, pos } = this.object(text);
    this.dispatch(tr => tr.delete(pos, pos + node.nodeSize), expected);
  }
  replaceSource(text, next) {
    const { node, pos } = this.object(text), expected = this.source.replace(text, () => next);
    this.dispatch(tr => node.type.name === "figure"
      ? tr.replaceWith(pos, pos + node.nodeSize, docOf(expected).nodeAt(pos))
      : tr.setNodeMarkup(pos, undefined, { ...node.attrs, value: node.attrs.value.replace(text, () => next) }), expected);
  }
}

const endings = [["LF", value => value], ["CRLF", value => value.replaceAll("\n", "\r\n")]];
const page = body => `Before stays.\n\n${body}\n\nAfter stays.\n`;
const roundTrips = source => {
  const json = docOf(source).toJSON();
  assert.equal(serialize(json, format), source);
  // Without the document snapshot, each block has to return its own source.
  assert.equal(serialize({ ...json, attrs: { ...json.attrs, original: null } }, format), source);
};

const EXERCISE = page("::: {#exr-problem}\n\n## Compute the mean\n\nUse the data in @tbl-data.\n\n:::");
const VIDEO = '<video src="demo.mp4"></video>';
const CUSTOM = page(`::: {#vid-demo}\n${VIDEO}\n\nDemo video.\n:::\n\nSee @vid-demo.`);
const IMAGES = ["image1.png", "image2.png"].map(name => `![](${name}){.fragment width="450" height="300"}`);
const STACK = page(`::: {.r-stack}\n${IMAGES.join("\n\n")}\n:::`);

for (const [name, native] of endings) {
  test(`an exercise div is editable, ${name}`, () => {
    const source = native(EXERCISE);
    roundTrips(source);
    assert.equal(blocks(source), "paragraph quarto-theorem paragraph");
    const typed = new Session(source);
    for (const text of ["Compute the mean", "Use the data in", "After stays.", "Before stays."]) typed.type(text);

    const removed = new Session(source);
    removed.remove("@tbl-data", source.replace("@tbl-data", ""));
    removed.type("Use the data in");
    removed.type("After stays.");

    const replaced = new Session(source);
    replaced.replaceSource("@tbl-data", "@tbl-other");
    replaced.type("Compute the mean");
  });

  test(`a div with an undeclared reference prefix shows its body, ${name}`, () => {
    const source = native(CUSTOM);
    roundTrips(source);
    assert.equal(blocks(source), "paragraph quarto-div paragraph paragraph");
    const typed = new Session(source);
    for (const text of ["Demo video.", "See", "After stays."]) typed.type(text);

    const removed = new Session(source);
    removed.remove(VIDEO, source.replace(native(`${VIDEO}\n\n`), ""));
    removed.type("Demo video.");
    removed.remove("@vid-demo", removed.source.replace("@vid-demo", ""));
    removed.type("After stays.");

    const replaced = new Session(source);
    replaced.replaceSource(VIDEO, '<video src="other.mp4" controls></video>');
    replaced.type("Demo video.");
    replaced.replaceSource("@vid-demo", "@vid-other");
    replaced.type("Before stays.");
  });

  test(`each image of a stack is an object, ${name}`, () => {
    const source = native(STACK);
    roundTrips(source);
    assert.equal(blocks(source), "paragraph quarto-r-stack paragraph");
    const first = new Session(source);
    first.remove(IMAGES[0], source.replace(native(`${IMAGES[0]}\n\n`), ""));
    first.type("After stays.");

    const second = new Session(source);
    second.remove(IMAGES[1], source.replace(native(`${IMAGES[1]}\n`), ""));
    second.type("Before stays.");

    for (const image of IMAGES) {
      const replaced = new Session(source);
      replaced.replaceSource(image, image.replace("450", "500"));
      replaced.type("After stays.");
    }
  });
}

test("a video with sources on lines of their own is one object", () => {
  const video = '<video controls>\n  <source src="demo.mp4">\n</video>';
  const source = page(`::: {#vid-demo}\n${video}\n\nDemo video.\n:::`), session = new Session(source);
  roundTrips(source);
  session.remove(video, source.replace(`${video}\n\n`, ""));
});

test("text typed in a plain div stays prose", () => {
  const session = new Session("::: {#my-part}\nPlain text.\n:::\n");
  session.type("Plain text.", "<b>", "\\<b\\>");
  session.type("text.");
});

test("code, math and a bare < beside typed text keep the div open", () => {
  const cases = [
    ["Use `<b>` here.", session => session.type("Use", "`", "\\`", 3), "Use\\` `<b>` here.", "here."],
    ["Take $a<b$ here.", session => session.type("Take", "$", "$", 4), "Take$ $a<b$ here.", "here."],
  ];
  for (const [text, edit, expected, next] of cases) {
    const around = body => `::: {#my-part}\n${body}\n:::\n\nAfter stays.\n`;
    const session = new Session(around(text));
    edit(session);
    assert.equal(session.source, around(expected));
    session.type(next);
    session.type("After stays.");
    assert.equal(blocks(session.source), "quarto-div paragraph");
  }
  const space = new Session("::: {#my-part}\nif a < b\n:::\n\nAfter stays.\n");
  const { node, pos } = space.find(item => item.isText && item.text === "if a < b", "the text");
  const at = pos + node.text.indexOf("<") + 1;
  space.dispatch(tr => tr.delete(at, at + 1), "::: {#my-part}\nif a <b\n:::\n\nAfter stays.\n");
  space.type("if a <b");
  space.type("After stays.");
  assert.equal(space.source, "::: {#my-part}\nifx a <b\n:::\n\nAfxter stays.\n");
  assert.equal(blocks(space.source), "quarto-div paragraph");
});

test("other HTML is text, as in a fragment and in a paragraph", () => {
  for (const [text, word] of [
    ["Some <b>bold</b> text.", "bold"],
    [`Watch ${VIDEO} here.`, "Watch"],
    ['<iframe src="a.html"></iframe>', "a.html"],
  ]) {
    for (const [before, after] of [["::: {#my-part}\n", "\n:::"], ["::: {.fragment}\n", "\n:::"], ["", ""]]) {
      const source = `${before}${text}${after}\n\nAfter stays.\n`, session = new Session(source);
      roundTrips(source);
      assert.equal(docOf(source).textContent, `${text}After stays.`);
      session.type(word);
      session.type("After stays.");
    }
  }
});

test("a video becomes an object when the text beside it goes", () => {
  for (const [body, gone] of [[`Watch ${VIDEO}`, "Watch "], [`${VIDEO}\nCaption below.`, "\nCaption below."]]) {
    const session = new Session(`::: {#my-part}\n${body}\n:::\n\nAfter stays.\n`);
    session.erase(gone);
    session.object(VIDEO);
    session.type("After stays.");
  }
});

for (const [name, native] of endings) {
  test(`Enter beside a video makes it an object, ${name}`, () => {
    const around = body => native(`::: {#my-part}\n${body}\n:::\n\nAfter stays.\n`);
    const below = new Session(around(`${VIDEO}\nCaption below.`));
    below.enter(VIDEO, VIDEO.length, around(`${VIDEO}\n\nCaption below.`));
    below.object(VIDEO);
    below.type("Caption below.", "x", "x", 0);
    below.type("After stays.");
    assert.equal(below.source, around(`${VIDEO}\n\nxCaption below.`).replace("After", "Afxter"));

    const above = new Session(around(`Watch ${VIDEO}`));
    above.enter("Watch", 5, around(`Watch\n\n${VIDEO}`));
    above.object(VIDEO);
    above.type("Watch", "x", "x", 5);
    above.type("After stays.");
    assert.equal(above.source, around(`Watchx\n\n${VIDEO}`).replace("After", "Afxter"));
  });
}

test("what a div with only an id may hold", () => {
  for (const [source, expected] of [
    ["::: {#my-part}\nPlain *text*.\n:::\n", "quarto-div"],
    ["::: {#my-part}\nSet `<b>` where $a<b$, see <https://example.org>.\n:::\n", "quarto-div"],
    ["::: {#my-part}\nSome <b>bold</b> text.\n:::\n", "quarto-div"],
    [`::: {#my-part}\nWatch ${VIDEO} here.\n:::\n`, "quarto-div"],
    [`::: {#my-part}\n${VIDEO}\nCaption below.\n:::\n`, "quarto-div"],
    ['::: {#my-part}\n<iframe src="a.html"></iframe>\n:::\n', "quarto-div"],
    ["::: {#my-part}\n\n:::\n", "raw_block"],
  ]) {
    assert.equal(blocks(source), expected, source);
    roundTrips(source);
  }
});

test("near misses read as before", () => {
  for (const [source, expected] of [
    ["::: {#summary}\nText.\n:::\n", "raw_block"],
    ["::: {#refs}\n:::\n", "raw_block"],
    ["::: {#vid-demo .wide}\nText.\n:::\n", "raw_block"],
    ["::: {.vid-demo}\nText.\n:::\n", "raw_block"],
    ["::: {#exr}\nText.\n:::\n", "raw_block"],
    ["::: {.r-stack .wide}\nText.\n:::\n", "raw_block"],
    ["::: {.r-stacked}\nText.\n:::\n", "raw_block"],
    ["::: {#sol-one}\nText.\n:::\n", "quarto-theorem"],
    ["::: {#fig-one}\nText.\n:::\n", "quarto-figure"],
    [`${VIDEO}\n`, "paragraph"],
  ]) {
    assert.equal(blocks(source), expected, source);
    roundTrips(source);
  }
  assert.equal(blocks(`::: {#vid-demo}\n${VIDEO}\n:::\n`, "markdown"), "markdown-div");
});
