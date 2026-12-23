import assert from "node:assert/strict";
import test from "node:test";
import { snapshot, validate } from "../../src/lib/compiler-visual/contract.js";
import { q2Title, q2TitleEdit, q2TitleParagraph } from "../../src/lib/compiler-visual/q2-title.js";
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

test("Q2 associates spaces adjoining matching emphasis delimiters", () => {
  const main = "p.qmd";
  for (const [tag, delimiter] of [["em", "*"], ["strong", "**"]]) {
    const html = `<p>Alpha <${tag}>Beta</${tag}> Gamma</p>`;
    const records = Uint32Array.of(
      3, 8, 0, 0, 5,
      html.indexOf("Beta"), html.indexOf("Beta") + 4, 0, 6 + delimiter.length, 10 + delimiter.length,
      html.indexOf("Gamma"), html.indexOf("Gamma") + 5, 0, 11 + 2 * delimiter.length, 16 + 2 * delimiter.length,
    );
    const map = source => q2Map({ html, records, paths: ["/p.qmd"] }, { texts: { [main]: source } });
    const extents = source => map(source).nodes.map(({ runs }) => runs[0].source.range);
    assert.deepEqual(extents(`Alpha ${delimiter}Beta${delimiter} Gamma`), [
      [0, 6], [6 + delimiter.length, 10 + delimiter.length],
      [10 + 2 * delimiter.length, 16 + 2 * delimiter.length],
    ]);
    const wrong = "~".repeat(delimiter.length);
    assert.deepEqual(extents(`Alpha ${wrong}Beta${wrong} Gamma`), [
      [0, 5], [6 + delimiter.length, 10 + delimiter.length],
      [11 + 2 * delimiter.length, 16 + 2 * delimiter.length],
    ]);
  }
});

test("Q2 binds the unique title template to a single literal YAML title", () => {
  const main = "p.qmd";
  const html = '<body>\n<section class="section level1">\n<h1>Learn with Quarto</h1>\n</section>\n</body>';
  const map = (source, output = html) => q2Map({
    html: output, records: new Uint32Array(), paths: [],
  }, { main, texts: { [main]: source } });
  for (const value of ['Learn with Quarto', '"Learn with Quarto"', "'Learn with Quarto'"]) {
    const source = `---\ntitle: ${value}\nformat: html\n---\n\nBody.\n`;
    const [node] = map(source).nodes;
    const [run] = node.runs;
    const from = source.indexOf("Learn");
    assert.equal(node.text, "Learn with Quarto");
    assert.equal(run.origin, "q2-title");
    assert.deepEqual(run.source.range, [from, from + node.text.length]);
    assert.equal(map(source, html + html).nodes.length, 0);
    assert.equal(map(source, html.replace("Learn", "See")).nodes.length, 0);
    assert.equal(map(source + html).nodes.length, 0);
    assert.equal(map(source + "# Learn with Quarto\n").nodes.length, 0);
    assert.equal(map(source, html.replace("<body>\n", "<body>\n<p>Earlier body</p>\n")).nodes.length, 0);
    const fromHtml = html.indexOf(node.text);
    const emitted = q2Map({ html, paths: ["/p.qmd"], records: Uint32Array.of(
      fromHtml, fromHtml + node.text.length, 0, from, from + node.text.length,
    ) }, { main, texts: { [main]: source } });
    assert.equal(emitted.nodes[0].runs[0].origin, "literal");

    const { yaml } = q2Title(source);
    assert.equal(q2TitleEdit(source, from, from + 5, "Explore", yaml), "Explore");
    assert.equal(q2TitleEdit(source, from, from + 5, '"syntax"', yaml), null);
    assert.equal(q2TitleEdit(source, yaml.from, yaml.to, "", yaml), null);
  }
  assert.equal(map("---\ntitle: Learn with Quarto\ntitle: Learn with Quarto\n---\n").nodes.length, 0);
  assert.equal(map("---\ntitle: >\n  Learn with Quarto\n---\n").nodes.length, 0);
});

test("Q2 title paragraph insertion starts after the front matter", () => {
  for (const eol of ["\n", "\r\n"]) {
    const frontMatter = ["---", 'title: "My Title"', "format: html", "---  ", "", ""].join(eol);
    const body = "Original body." + eol;
    const source = frontMatter + body;
    const { yaml } = q2Title(source);
    const { at, insert, caret } = q2TitleParagraph(source, yaml);
    assert.equal(at, frontMatter.length);
    assert.equal(caret, at);
    assert.equal(insert, eol.repeat(2));
    assert.equal(source.slice(0, at) + "New paragraph." + insert + source.slice(at),
      frontMatter + "New paragraph." + eol.repeat(2) + body);
    assert.equal(q2TitleParagraph(source, { ...yaml, to: yaml.to - 1 }), null);
    const tight = frontMatter.slice(0, -eol.length) + body;
    assert.equal(q2TitleParagraph(tight, q2Title(tight).yaml), null);
  }
});

test("Q2 title accepts a trailing space and the word typed after it", () => {
  const main = "p.qmd";
  const html = '<body>\n<section class="section level1">\n<h1>My Title</h1>\n</section>\n</body>';
  for (const quote of ["", '"']) {
    const source = `---\ntitle: ${quote}My Title${quote}\n---\n\nBody.\n`;
    let { yaml } = q2Title(source);
    const run = { ...yaml };
    let text = source, at = run.to;
    for (const char of " Again") {
      assert.equal(q2TitleEdit(text, at, at, char, run), char);
      text = text.slice(0, at) + char + text.slice(at);
      at++;
      run.to++;
    }
    assert.equal(q2Title(text).text, "My Title Again");

    // A page compiled while the space is last ends its title run before it.
    const spaced = source.replace("My Title", "My Title ");
    const [node] = q2Map({ html, records: new Uint32Array(), paths: [] }, { main, texts: { [main]: spaced } }).nodes;
    const from = spaced.indexOf("My");
    assert.deepEqual(node.runs[0].source.range, [from, from + "My Title".length]);
    ({ yaml } = q2Title(spaced));
    assert.equal(yaml.to, from + "My Title".length);
    assert.equal(q2TitleEdit(spaced, yaml.to, yaml.to, "s", yaml), "s");
    assert.equal(q2TitleEdit(spaced, from, from, " ", yaml), null);
  }
});
