// The project facts of an editor: the bibliography analysis, the citation
// underlines and the live index, driven without a view or a document.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadRunes } from "../helpers/runes.mjs";
import { citationsChanged } from "../../src/lib/citation-keys-extension.js";
import { indexChanged } from "../../src/lib/document-index-extensions/context.js";
import { bibliographyCache } from "../../src/lib/bibliography.js";

const { createProjectFacts } = await loadRunes(new URL("../../src/lib/project-facts.svelte.js", import.meta.url));

const flush = () => new Promise((resolve) => setImmediate(resolve));
const BIB = { "main.tex": "\\cite{a}", "refs.bib": "@article{a, title={A}}" };
const RESULT = { entries: [{ key: "a", type: "article", title: "A" }], diagnostics: [] };

function fixture({ texts = BIB, analyze = async () => RESULT } = {}) {
  bibliographyCache.clear();
  const state = { texts: { ...texts }, file: "main.tex", entry: "main.tex", analyze };
  const session = {
    doc: {},
    tree() {
      return {
        texts: { ...state.texts },
        files: Object.fromEntries(Object.keys(state.texts).map((path) => [path, { kind: "text", id: path }])),
        digests: {},
      };
    },
    pathOf: (id) => id,
  };
  const calls = { signals: [], bibliography: [], available: 0 };
  const facts = createProjectFacts({
    get session() { return session; },
    get file() { return state.file; },
    get entry() { return state.entry; },
    get analyze() { return state.analyze; },
    textOf: (id) => (state.texts[id] === undefined ? undefined : { id, toString: () => state.texts[id] }),
    signal: (effect) => calls.signals.push(effect),
    onbibliography: (result, request) => calls.bibliography.push({ result, request }),
    onavailable: () => { calls.available += 1; },
  });
  return { facts, state, calls };
}

const count = (calls, effectType) => calls.signals.filter((effect) => effect.is(effectType)).length;

test("a result that arrives after a newer schedule is dropped", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = [];
  const { facts, calls } = fixture({ analyze: () => new Promise((resolve) => pending.push(resolve)) });
  facts.refresh();
  await flush();
  facts.schedule();
  pending[0](RESULT);
  await flush();
  assert.deepEqual(calls.bibliography, []);
  assert.deepEqual(facts.entries, []);
});

test("a result that arrives after stop is dropped", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = [];
  const { facts, calls } = fixture({ analyze: () => new Promise((resolve) => pending.push(resolve)) });
  facts.refresh();
  await flush();
  facts.stop();
  pending[0](RESULT);
  await flush();
  assert.deepEqual(calls.bibliography, []);
  assert.deepEqual(facts.entries, []);
});

test("schedule waits 120 ms and coalesces repeated calls into one analysis", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let analyses = 0;
  const { facts } = fixture({ analyze: async () => { analyses += 1; return RESULT; } });
  facts.schedule();
  facts.schedule();
  facts.schedule();
  t.mock.timers.tick(119);
  await flush();
  assert.equal(analyses, 0);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(analyses, 1);
  assert.deepEqual(facts.entries.map((entry) => entry.key), ["a"]);
});

test("a cache hit with the same result does not signal citationsChanged again", async () => {
  const { facts, calls } = fixture();
  facts.refresh();
  await flush();
  const first = count(calls, citationsChanged);
  assert.ok(first > 0);
  facts.refresh();
  await flush();
  assert.equal(count(calls, citationsChanged), first);
});

test("an analysis failure publishes a warning and empties the entries", async () => {
  const { facts, calls } = fixture({ analyze: async () => { throw new Error("parser failed"); } });
  facts.refresh();
  await flush();
  assert.deepEqual(facts.entries, []);
  const [diagnostic] = calls.bibliography.at(-1).result.diagnostics;
  assert.equal(diagnostic.severity, "warning");
  assert.equal(diagnostic.file, "main.tex");
  assert.equal(typeof diagnostic.message, "string");
});

test("no analysis runs when the project has no bibliography", async () => {
  let analyses = 0;
  const { facts, calls } = fixture({
    texts: { "main.tex": "plain text" },
    analyze: async () => { analyses += 1; return RESULT; },
  });
  facts.refresh();
  await flush();
  assert.equal(analyses, 0);
  assert.deepEqual(calls.bibliography.map(({ result }) => result), [{ entries: [], diagnostics: [] }]);
  assert.deepEqual(facts.entries, []);
});

test("onavailable fires when entries arrive where there were none", async () => {
  const { facts, state, calls } = fixture();
  facts.refresh();
  await flush();
  assert.equal(calls.available, 1);
  facts.refresh();
  await flush();
  assert.equal(calls.available, 1);
  // A changed bibliography empties the entries until its own analysis is in.
  state.texts["refs.bib"] = "@article{b, title={B}}";
  facts.refresh();
  assert.deepEqual(facts.entries, []);
  await flush();
  assert.equal(calls.available, 2);
});

test("index reflects an edit after touch, and signals the change in a microtask", async () => {
  const { facts, state, calls } = fixture({ texts: { "main.tex": "\\label{fig:a}" } });
  facts.refresh();
  await flush();
  calls.signals.length = 0;
  state.texts["main.tex"] = "\\label{fig:b}";
  facts.touch();
  assert.deepEqual(facts.index().names("label"), ["fig:b"]);
  assert.equal(count(calls, indexChanged), 0);
  await flush();
  assert.equal(count(calls, indexChanged), 1);
});

test("schedule refreshes the index after 300 ms", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { facts, state, calls } = fixture({ texts: { "main.tex": "\\label{fig:a}" } });
  facts.refresh();
  await flush();
  calls.signals.length = 0;
  state.texts["main.tex"] = "\\label{fig:b}";
  facts.schedule();
  t.mock.timers.tick(299);
  await flush();
  assert.equal(count(calls, indexChanged), 0);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(count(calls, indexChanged), 1);
});

test("reindex re-reads the files that match its suffix even when their text is unchanged", async () => {
  const { facts, calls } = fixture({ texts: { "main.tex": "\\label{fig:a}" } });
  facts.refresh();
  await flush();
  calls.signals.length = 0;
  facts.reindex(".md");
  await flush();
  assert.equal(count(calls, indexChanged), 0);
  facts.reindex(".tex");
  await flush();
  assert.equal(count(calls, indexChanged), 1);
});
