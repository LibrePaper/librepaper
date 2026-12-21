import assert from "node:assert/strict";
import test from "node:test";
import { snapshot, validate } from "../../src/lib/compiler-visual/contract.js";
import { q2Map } from "../../src/lib/compiler-visual/q2-map.js";

function read(project, map, ...values) {
  const nodes = values.map(data => ({ nodeType: 3, data }));
  const element = (name, childNodes) => ({
    nodeType: 1, childNodes, matches: selector => selector.split(",").includes(name),
  });
  const doc = { body: element("body", nodes.map(node => element("p", [node]))) };
  const { runs, stats } = validate(doc, { ...map, snapshot: snapshot(project) }, project);
  return { selections: nodes.map(node => runs.get(node) ?? []), stats };
}

test("Q2 binds escaped Unicode and original horizontal spaces using UTF-8 offsets", () => {
  const main = "paper.qmd";
  const project = { main, texts: { [main]: "α\r\n🌊 &é" } };
  const map = q2Map({
    html: "<p>🌊 &amp;é</p>",
    paths: ["/paper.qmd"],
    records: Uint32Array.of(3, 7, 0, 4, 8, 8, 13, 0, 9, 10, 13, 15, 0, 10, 12),
  }, project);
  const { selections: [runs] } = read(project, map, "🌊 &é");
  assert.equal(runs.length, 1);
  assert.deepEqual(
    [runs[0].start, runs[0].end, runs[0].file, runs[0].from, runs[0].to, runs[0].editable],
    [0, 5, main, 3, 8, true],
  );
});

test("Q2 paths preserve a real project directory and require exact VFS ownership", () => {
  const main = "paper.qmd", nested = "project/paper.qmd";
  const project = { main, active: nested, texts: { [main]: "go", [nested]: "go" } };
  const map = q2Map({
    html: "<p>go</p>",
    paths: ["/project/paper.qmd"],
    records: Uint32Array.of(3, 5, 0, 0, 2),
  }, project);
  const { selections: [[run]] } = read(project, map, "go");
  assert.equal(run.file, nested);
  assert.equal(run.editable, true);
});

test("Q2 does not authorize writes for invalid records or unequal decoded text", () => {
  const project = { main: "p.qmd", texts: { "p.qmd": "🌊" } };
  for (const records of [
    [3, 7, 0, 0, 4],
    Uint32Array.of(3, 7, 0, 0),
    Uint32Array.of(4, 7, 0, 0, 4),
    Uint32Array.of(3, 7, 0, 1, 4),
    Uint32Array.of(3, 7, 1, 0, 4),
    Uint32Array.of(3, 7, 0, 0, 5),
  ]) {
    const map = q2Map({ html: "<p>🌊</p>", paths: ["/p.qmd"], records }, project);
    assert.equal(read(project, map, "🌊").stats.editableBytes, 0);
  }
  const map = q2Map({
    html: "<p>🌈</p>", paths: ["/p.qmd"], records: Uint32Array.of(3, 7, 0, 0, 4),
  }, project);
  assert.equal(read(project, map, "🌈").stats.editableBytes, 0);
});

test("Q2 repeated source claims lock both copies and a discarded claim locks the survivor", () => {
  const project = { main: "p.qmd", texts: { "p.qmd": "go" } };
  const first = [3, 5, 0, 0, 2];
  const repeated = q2Map({
    html: "<p>go</p><p>go</p>", paths: ["/p.qmd"],
    records: Uint32Array.of(...first, 12, 14, 0, 0, 2),
  }, project);
  assert.deepEqual(read(project, repeated, "go", "go").selections.map(([run]) => run.editable), [false, false]);

  const hidden = q2Map({
    html: "<p>go</p><script>go</script>", paths: ["/p.qmd"],
    records: Uint32Array.of(...first, 17, 19, 0, 0, 2),
  }, project);
  assert.equal(read(project, hidden, "go").stats.editableBytes, 0);
});
