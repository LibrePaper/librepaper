import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { createReviewPlugin as legacyPlugin, updateReview as legacyUpdate } from "../../web/src/lib/prosemirror/review.js";
import { createReviewPlugin, updateReview } from "../../web/src/lib/prosemirror-v2/review.js";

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
function stateFor(factory, data = review, lookup = () => candidate, document = doc) {
  const plugin = factory(data, lookup);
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
function parity(data, lookup = () => candidate, document = doc) {
  const old = stateFor(legacyPlugin, data, lookup, document), next = stateFor(createReviewPlugin, data, lookup, document);
  assert.deepEqual(decorationData(next.plugin, next.state), decorationData(old.plugin, old.state));
  return next;
}

test("same cached map/document preserve comments, authors, tracked additions and removed-gap presentation", () => {
  const { plugin, state } = parity(review), data = decorationData(plugin, state);
  assert.equal(data.length, 5);
  assert.equal(data.some(item => item.attrs?.class === "pm-review-comment pm-review-highlight pm-review-selected"), true);
  assert.equal(data.some(item => item.attrs?.class === "pm-review-added pm-review-change-mine pm-review-change-selected"), true);
  assert.deepEqual(data.find(item => item.widget)?.widget, { tag: "del", classes: "pm-review-removed pm-review-change-mine pm-review-change-selected", title: "Writer", text: "Removed text", change: "addition" });
});
test("flat review data, author filters, unsafe colors and invalid offsets retain parity", () => {
  parity({ ...review, authors: review.authors.spans, changes: review.changes.changes, gaps: review.changes.gaps, selectedChange: "addition", me: { who: "writer" } });
  const filtered = parity({ ...review, authors: { ...review.authors, only: "someone-else" } });
  assert.equal(decorationData(filtered.plugin, filtered.state).some(item => item.attrs?.["data-review-author"]), false);
  parity({ ...review, comments: [...review.comments, { id: "bad", from: -1, to: 3 }, { id: "empty", from: 2, to: 2 }, { id: "backwards", from: 5, to: 2 }, { id: "color", from: 1, to: 3, highlight: true, color: "url(bad)" }],
    authors: { spans: [{ from: 2, to: 3, key: "author", colour: "red" }] },
    changes: { ...review.changes, gaps: [...review.changes.gaps, { at: 999, fragments: [{ text: "Hidden" }] }] } });
});
test("clean/null/empty reviews emit nothing and do not request a map", () => {
  for (const data of [null, { ...review, clean: true }, { source, format: "markdown" }]) {
    let calls = 0;
    const item = stateFor(createReviewPlugin, data, () => { calls++; return candidate; });
    assert.deepEqual(decorationData(item.plugin, item.state), []);
    assert.equal(calls, 0);
    parity(data);
  }
});
test("local mapping shifts decorations without another cache lookup, including removed widgets", () => {
  let calls = 0;
  const next = stateFor(createReviewPlugin, review, () => { calls++; return candidate; }), old = stateFor(legacyPlugin);
  const initialCalls = calls;
  for (const [from, to, text] of [[1, 1, "X"], [4, 7, ""], [2, 3, "YZ"]]) {
    next.state = next.state.apply(next.state.tr.insertText(text, from, to));
    old.state = old.state.apply(old.state.tr.insertText(text, from, to));
    assert.deepEqual(decorationData(next.plugin, next.state), decorationData(old.plugin, old.state));
    assert.equal(calls, initialCalls);
  }
});
test("updateReview replaces metadata without history and clean toggles preserve source", () => {
  const old = stateFor(legacyPlugin), next = stateFor(createReviewPlugin);
  const fakeView = item => ({ state: item.state, metadata: [], dispatch(tr) { this.metadata.push(tr.getMeta("addToHistory")); this.state = this.state.apply(tr); } });
  const a = fakeView(old), b = fakeView(next);
  for (const data of [{ ...review, clean: true }, review, null]) {
    legacyUpdate(a, data); updateReview(b, data);
    assert.deepEqual(decorationData(next.plugin, b.state), decorationData(old.plugin, a.state));
    assert.equal(b.state.doc.textContent, source);
  }
  assert.deepEqual(b.metadata, [false, false, false]);
  assert.equal(updateReview(null, review), false);
  assert.equal(updateReview(fakeView({ state: EditorState.create({ schema, doc }) }), review), false);
});
test("missing/stale/format-mismatched or positional-mismatched maps never trigger a parser fallback", () => {
  const changed = EditorState.create({ schema, doc }).apply(EditorState.create({ schema, doc }).tr.insertText("X", 1)).doc;
  for (const lookup of [null, () => null, () => ({ ...candidate, source: source + "X" }), () => ({ ...candidate, format: "typst" }), () => ({ ...candidate, doc: changed })]) {
    const item = stateFor(createReviewPlugin, review, lookup);
    assert.deepEqual(decorationData(item.plugin, item.state), []);
  }
});
test("blank rows and repeated prose use the supplied positional structure exactly", () => {
  const document = schema.node("doc", null, [schema.node("paragraph", null, schema.text("Same")), schema.node("paragraph"), schema.node("paragraph", null, schema.text("Same"))]);
  const data = { source: "Same\n\n\n\nSame", format: "quarto", comments: [{ id: "later", from: 8, to: 12 }], changes: { gaps: [{ at: 4, fragments: [{ id: "gap", change: "removed", text: "Deleted" }] }] } };
  const mapping = { toVisual: (at, assoc) => at <= 4 ? at + 1 : at >= 8 && at <= 12 ? at + 1 : assoc < 0 ? 6 : 8 };
  const item = parity(data, () => ({ source: data.source, format: data.format, doc: document, map: mapping }), document);
  assert.equal(decorationData(item.plugin, item.state).some(value => value.attrs?.["data-review-comment"] === "later" && value.from === 9 && value.to === 13), true);
});
test("actual V2 view dependency closure excludes the V1 parser, mapper and review fallback", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const report = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("./v2-size.mjs", import.meta.url)), root],
    { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }));
  assert.deepEqual(report.directLegacyEdges, []);
  assert.deepEqual(report.unintendedLegacyDependencies.paths, []);
  assert.deepEqual(report.retainedV1.paths.filter(path => /\/(?:core|positions|review)\.js$/.test(path)), []);
  const projected = report.projectedRetirement;
  assert.equal(projected.achieved, false);
  assert.match(projected.condition, /Org and draft recovery/);
  assert.deepEqual(projected.wholeV2, report.currentV2);
  assert.ok(projected.retainedV1.paths.includes("web/src/lib/prosemirror-shared/draft-comparison.js"));
  for (const path of report.retainedV1.paths) assert.ok(projected.retainedV1.paths.includes(path));
  assert.equal(new Set(projected.retainedV1.paths).size, projected.retainedV1.files);
  assert.equal(projected.outsideProductionDelta, report.accounting.outsideProductionDelta);
  assert.equal(projected.handwrittenFootprint, report.currentV2.lines + projected.retainedV1.lines + report.accounting.outsideProductionDelta);
  assert.equal(projected.hypotheticalSavings, report.baseline.handwritten - projected.handwrittenFootprint);
  assert.equal(projected.minimumSavingsTarget, 10000);
  assert.equal(projected.hypotheticalTargetMet, projected.hypotheticalSavings >= 10000);
  assert.equal(report.accounting.actualCombinedDelta, report.currentV1.lines + report.currentV2.lines + report.accounting.outsideProductionDelta - report.baseline.handwritten);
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
    const events = [], legacyEvents = [];
    const data = log => ({ ...review, onComment: id => log.push(["comment", id]), onChangeSelect: id => log.push(["change", id]) });
    const old = stateFor(legacyPlugin, data(legacyEvents)), next = stateFor(createReviewPlugin, data(events));
    for (const [kind, id] of [["comment", "note"], ["change", "addition"]]) {
      const event = { target: new Target(kind, id) };
      assert.equal(next.plugin.props.handleDOMEvents.click({ state: next.state }, event), old.plugin.props.handleDOMEvents.click({ state: old.state }, event));
    }
    assert.deepEqual(events, legacyEvents);
    assert.deepEqual(events, [["comment", "note"], ["change", "addition"]]);
  } finally { if (original === undefined) delete globalThis.Element; else globalThis.Element = original; }
});
