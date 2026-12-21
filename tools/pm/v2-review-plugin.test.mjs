import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { createReviewPlugin, updateReview } from "../../web/src/lib/prosemirror-shared/review.js";

const schema = new Schema({ nodes: { doc: { content: "paragraph+" }, paragraph: { content: "text*", toDOM: () => ["p", 0] }, text: {} } });
const source = "Alpha beta.", doc = schema.node("doc", null, [schema.node("paragraph", null, [schema.text(source)])]);
const map = { toVisual: offset => Number.isInteger(offset) && offset >= 0 && offset <= source.length ? offset + 1 : null };
const candidate = { source, format: "markdown", doc, map };
const review = {
  source, format: "markdown", tracked: true,
  comments: [{ id: "note", from: 0, to: 5 }, { id: "highlight", from: 6, to: 10, color: "#ffcc00", highlight: true, selected: true }],
  authors: { spans: [{ from: 0, to: 5, key: "writer", title: "Writer", colour: "#123456" }] },
  changes: { changes: [{ id: "addition", from: 6, to: 10, who: "writer", author: "Writer" }],
    gaps: [{ at: 5, fragments: [{ id: "fragment", change: "addition", text: "Removed text" }] }], selected: "addition", me: { who: "writer" } },
};
function stateFor(data = review, lookup = () => candidate, document = doc) {
  const plugin = createReviewPlugin(data, lookup);
  return { plugin, state: EditorState.create({ schema, doc: document, plugins: [plugin] }) };
}
// Only widget presentation needs a DOM factory. Compare plain scalars, never PM nodes.
function decorationData(plugin, state) {
  const original = globalThis.document;
  globalThis.document = { createElement: tag => ({ tagName: tag, dataset: {}, className: "", title: "", textContent: "" }) };
  try {
    return plugin.props.decorations(state).find().map(decoration => {
      const widget = typeof decoration.type.toDOM === "function" ? decoration.type.toDOM(null, () => decoration.from) : null;
      return { from: decoration.from, to: decoration.to, attrs: decoration.type.attrs ?? null,
        widget: widget && { tag: widget.tagName, classes: widget.className, title: widget.title, text: widget.textContent, change: widget.dataset.reviewChange },
        side: decoration.spec.side ?? null, key: decoration.spec.key ?? null };
    });
  } finally { if (original === undefined) delete globalThis.document; else globalThis.document = original; }
}
test("same cached map/document preserve comments, authors, tracked additions and removed-gap presentation", () => {
  const { plugin, state } = stateFor(review), data = decorationData(plugin, state);
  assert.equal(data.length, 5);
  assert.equal(data.some(item => item.attrs?.class === "pm-review-comment pm-review-highlight pm-review-selected"), true);
  assert.equal(data.some(item => item.attrs?.class === "pm-review-added pm-review-change-mine pm-review-change-selected"), true);
  assert.deepEqual(data.find(item => item.widget)?.widget, { tag: "del", classes: "pm-review-removed pm-review-change-mine pm-review-change-selected", title: "Writer", text: "Removed text", change: "addition" });
});
test("flat review data, author filters, unsafe colors and invalid offsets produce only valid decorations", () => {
  const flat = stateFor({ ...review, authors: review.authors.spans, changes: review.changes.changes, gaps: review.changes.gaps, selectedChange: "addition", me: { who: "writer" } });
  const nested = stateFor();
  assert.deepEqual(decorationData(flat.plugin, flat.state), decorationData(nested.plugin, nested.state));
  const filtered = stateFor({ ...review, authors: { ...review.authors, only: "someone-else" } });
  assert.equal(decorationData(filtered.plugin, filtered.state).some(item => item.attrs?.["data-review-author"]), false);
  const malformed = stateFor({ ...review, comments: [...review.comments, { id: "bad", from: -1, to: 3 }, { id: "empty", from: 2, to: 2 }, { id: "backwards", from: 5, to: 2 }, { id: "color", from: 1, to: 3, highlight: true, color: "url(bad)" }],
    authors: { spans: [{ from: 2, to: 3, key: "author", colour: "red" }] },
    changes: { ...review.changes, gaps: [...review.changes.gaps, { at: 999, fragments: [{ text: "Hidden" }] }] } });
  const items = decorationData(malformed.plugin, malformed.state);
  assert.equal(items.length, 6);
  assert.equal(items.find(item => item.attrs?.["data-review-comment"] === "color").attrs.style, undefined);
  assert.equal(items.find(item => item.attrs?.["data-review-author"]).attrs.style, undefined);
});
test("null/empty reviews emit nothing and do not request a map", () => {
  for (const data of [null, { source, format: "markdown" }]) {
    let calls = 0;
    const item = stateFor(data, () => { calls++; return candidate; });
    assert.deepEqual(decorationData(item.plugin, item.state), []);
    assert.equal(calls, 0);
  }
});
test("local mapping shifts decorations without another cache lookup, including removed widgets", () => {
  let calls = 0;
  const next = stateFor(review, () => { calls++; return candidate; });
  const initialCalls = calls;
  for (const [from, to, text, gap] of [[1, 1, "X", 7], [4, 6, "", 5], [2, 3, "YZ", 6]]) {
    next.state = next.state.apply(next.state.tr.insertText(text, from, to));
    assert.equal(decorationData(next.plugin, next.state).find(item => item.widget)?.from, gap);
    assert.equal(calls, initialCalls);
  }
});
test("updateReview replaces metadata without history and preserves source", () => {
  const next = stateFor();
  const fakeView = item => ({ state: item.state, metadata: [], dispatch(tr) { this.metadata.push(tr.getMeta("addToHistory")); this.state = this.state.apply(tr); } });
  const b = fakeView(next);
  for (const data of [review, null]) {
    updateReview(b, data);
    assert.equal(decorationData(next.plugin, b.state).length, data === review ? 5 : 0);
    assert.equal(b.state.doc.textContent, source);
  }
  assert.deepEqual(b.metadata, [false, false]);
  assert.equal(updateReview(null, review), false);
  assert.equal(updateReview(fakeView({ state: EditorState.create({ schema, doc }) }), review), false);
});
test("missing/stale/format-mismatched or positional-mismatched maps never trigger a parser fallback", () => {
  const changed = EditorState.create({ schema, doc }).apply(EditorState.create({ schema, doc }).tr.insertText("X", 1)).doc;
  for (const lookup of [null, () => null, () => ({ ...candidate, source: source + "X" }), () => ({ ...candidate, format: "typst" }), () => ({ ...candidate, doc: changed })]) {
    const item = stateFor(review, lookup);
    assert.deepEqual(decorationData(item.plugin, item.state), []);
  }
});
test("blank rows and repeated prose use the supplied positional structure exactly", () => {
  const document = schema.node("doc", null, [schema.node("paragraph", null, schema.text("Same")), schema.node("paragraph"), schema.node("paragraph", null, schema.text("Same"))]);
  const data = { source: "Same\n\n\n\nSame", format: "quarto", comments: [{ id: "later", from: 8, to: 12 }], changes: { gaps: [{ at: 4, fragments: [{ id: "gap", change: "removed", text: "Deleted" }] }] } };
  const mapping = { toVisual: (at, assoc) => at <= 4 ? at + 1 : at >= 8 && at <= 12 ? at + 1 : assoc < 0 ? 6 : 8 };
  const item = stateFor(data, () => ({ source: data.source, format: data.format, doc: document, map: mapping }), document);
  assert.equal(decorationData(item.plugin, item.state).some(value => value.attrs?.["data-review-comment"] === "later" && value.from === 9 && value.to === 13), true);
});
test("actual V2 view dependency closure excludes the V1 parser, mapper and review fallback", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const report = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("./v2-size.mjs", import.meta.url)), root],
    { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }));
  assert.deepEqual(report.directLegacyEdges, []);
  assert.deepEqual(report.unintendedLegacyDependencies.paths, []);
  assert.deepEqual(report.currentV1.paths, []);
  const { retirement, accounting } = report;
  assert.equal(retirement.achieved, true);
  assert.equal(retirement.handwrittenFootprint, report.currentV2.lines + report.currentShared.lines + accounting.outsideProductionDelta);
  assert.equal(retirement.savings, report.baseline.handwritten - retirement.handwrittenFootprint);
  assert.equal(retirement.minimumSavingsTarget, 10000);
  assert.equal(retirement.targetMet, retirement.savings >= 10000);
  assert.equal(accounting.actualCombinedDelta, -retirement.savings);
});
test("comment and change decoration clicks preserve host callback routing", () => {
  const original = globalThis.Element;
  class Target {
    constructor(kind, id) { this.kind = kind; this.id = id; }
    closest(selector) { return selector === `[data-review-${this.kind}]` ? this : null; }
    getAttribute() { return this.id; }
  }
  globalThis.Element = Target;
  try {
    const events = [];
    const data = log => ({ ...review, onComment: id => log.push(["comment", id]), onChangeSelect: id => log.push(["change", id]) });
    const next = stateFor(data(events));
    for (const [kind, id] of [["comment", "note"], ["change", "addition"]]) {
      const event = { target: new Target(kind, id) };
      assert.equal(next.plugin.props.handleDOMEvents.click({ state: next.state }, event), false);
    }
    assert.deepEqual(events, [["comment", "note"], ["change", "addition"]]);
  } finally { if (original === undefined) delete globalThis.Element; else globalThis.Element = original; }
});

test("peer presence without review annotations still displays selections and carets", () => {
  const peers = [{ anchor: 0, head: 5, name: "Alex", colorClassName: "blue", peer: "a" }];
  const lookup = () => ({ ...candidate, map: { ...map, fit: (from, to) => ({ from, to }) } });
  const { plugin, state } = stateFor({ source, format: "markdown", peers }, lookup);
  const data = decorationData(plugin, state);
  assert.equal(data.length, 2);
  assert.equal(data.find(item => item.widget)?.from, 6);
  const selection = data.find(item => item.attrs?.["data-peer-name"] === "Alex");
  assert.deepEqual([selection.from, selection.to], [1, 6]);
});
