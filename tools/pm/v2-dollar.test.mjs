import assert from "node:assert/strict";
import test from "node:test";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";

const shown = snapshot => snapshot.fields.map(field => field.value ?? field.text).join("");
const items = blocks => blocks.flatMap(block => [block, ...items([...(block.inline || []), ...(block.children || [])])]);
const math = snapshot => items(snapshot.blocks).filter(item => item.kind === "opaque" && item.text.includes("$")).map(item => item.text);
/** One edit at source offsets, as the view sends it. */
function edit(source, format, from, to, text) {
  const snapshot = parseDocument(source, format);
  const field = snapshot.fields.find(item => item.from <= from && to <= item.to);
  assert.ok(field, `editable text at ${from} in ${source}`);
  return planEdit(snapshot, { kind: "replace", id: field.id, from: from - field.from, to: to - field.from, text });
}
/** Type one character at a time; every keystroke must land in text that is still editable. */
function type(source, format, at, text) {
  for (const char of text) {
    const plan = edit(source, format, at, at, char);
    assert.ok(plan, `${char} in ${source}`);
    ({ source, caret: at } = plan);
  }
  return source;
}
const cell = (quote, body) => `Before.\n\n\`\`\`{r}\n#| fig-cap: ${quote}${body}${quote}\nplot(x)\n\`\`\`\n\nAfter.\n`;

for (const format of ["markdown", "quarto"]) {
  test(`${format}: dollars that open no math are ordinary text`, () => {
    for (const source of ["The lunch cost $5 and the coffee cost $10 in total.", "It cost $5.", "$5 is cheap", "It is in US$",
      "Pay $ 5 and 6$ now", "a $$ b", "$x $y", "$5$6"]) {
      const snapshot = parseDocument(source, format);
      assert.deepEqual(snapshot.fields.map(field => field.text), [source]);
      assert.deepEqual(math(snapshot), []);
    }
    const emphasis = parseDocument("The *cost $5* and more", format);
    assert.deepEqual(emphasis.fields.map(field => [field.text, field.marks]), [["The ", []], ["cost $5", ["em"]], [" and more", []]]);
    const escaped = parseDocument(String.raw`Pay \$5 or \$6`, format);
    assert.deepEqual(escaped.fields.map(field => field.text), ["Pay ", "\\$", "5 or ", "\\$", "6"]);
    assert.equal(shown(escaped), "Pay $5 or $6");
  });

  test(`${format}: real math stays one protected object`, () => {
    for (const [source, expected, text] of [
      ["The $x$ item costs $5 and $y+1$ too.", ["$x$", "$y+1$"], "The  item costs $5 and  too."],
      ["So $$x^2$$ holds", ["$$x^2$$"], "So  holds"],
      [String.raw`So $a\$b$ holds`, [String.raw`$a\$b$`], "So  holds"],
      [String.raw`So $x \text{ if $y$}$ holds`, [String.raw`$x \text{ if $y$}$`], "So  holds"],
      ["Price ${n} here", ["${n}"], "Price  here"],
      ["$$\nx^2\n$$", ["$$\nx^2\n$$"], ""],
    ]) {
      const snapshot = parseDocument(source, format);
      assert.deepEqual(math(snapshot), expected);
      assert.equal(shown(snapshot), text);
    }
  });

  for (const newline of ["\n", "\r\n"]) test(`${format}: math crosses a line break but not a blank line or a list item (${newline.length})`, () => {
    for (const [source, expected, text] of [
      ["Let $x +\ny$ be 5.\n", ["$x +", "y$"], "Let  be 5."],
      ["- Let $x +\n  y$ be 5.\n", ["$x +", "  y$"], "Let  be 5."],
      ["Cost $5\n\nand 6$ too.\n", [], "Cost $5and 6$ too."],
      ["- cost $5\n- price 6$ more\n", [], "cost $5price 6$ more"],
    ]) {
      const snapshot = parseDocument(source.replaceAll("\n", newline), format);
      assert.deepEqual(math(snapshot), expected);
      assert.equal(shown(snapshot), text);
    }
    const source = `Pay $5 now.${newline}${newline}Then 6$.${newline}`;
    assert.equal(type(source, format, 7, "$"), source.replace("now", () => "\\$now"));
  });

  test(`${format}: typed dollars are escaped and stay editable`, () => {
    for (const [source, at, text, expected, visible] of [
      ["Rent is due.", 0, "$5 ", String.raw`\$5 Rent is due.`, "$5 Rent is due."],
      ["Pay now.", 4, "$5 ", String.raw`Pay \$5 now.`, "Pay $5 now."],
      ["Pay", 3, " $5", String.raw`Pay \$5`, "Pay $5"],
      ["Let be", 4, "$x$", String.raw`Let \$x\$be`, "Let $x$be"],
      ["cost $5 and 10", 14, "$", String.raw`cost $5 and 10\$`, "cost $5 and 10$"],
    ]) {
      assert.equal(type(source, format, at, text), expected);
      assert.equal(edit(source, format, at, at, text).source, expected, "one paste gives the same bytes");
      const fresh = parseDocument(expected, format);
      assert.deepEqual(math(fresh), []);
      assert.equal(shown(fresh), visible);
    }
  });

  test(`${format}: text beside math cannot change it`, () => {
    const source = "Let $x$ be.";
    for (const [at, text, expected] of [[4, "a", "Let a$x$ be."], [7, "a", "Let $x$a be."], [4, "$", String.raw`Let \$$x$ be.`], [7, "$", String.raw`Let $x$\$ be.`]]) {
      assert.equal(type(source, format, at, text), expected);
      assert.deepEqual(math(parseDocument(expected, format)), ["$x$"]);
    }
    assert.equal(edit(source, format, 7, 7, "5"), null, "a digit would turn the math into text");
    assert.equal(edit("Let $x$ 5.", format, 7, 8, ""), null, "so would deleting the space before one");
  });

  test(`${format}: an edit cannot pair two bare dollars`, () => {
    const source = "Paid $5 and $ten";
    assert.equal(edit(source, format, 11, 12, ""), null);
    assert.equal(edit(source, format, 12, 12, "x"), null);
    assert.equal(edit(source, format, 0, 4, "Cost").source, "Cost $5 and $ten");
    assert.equal(edit("Paid $5 or 6$7.", format, 13, 14, ""), null);
    const split = parseDocument("Cost $5\n\nand 6$ too.", format);
    assert.equal(planEdit(split, { kind: "join", id: split.fields.find(field => field.text === "and 6$ too.").id }), null);
  });

  test(`${format}: every text owner shares the rule`, () => {
    for (const source of ["# Old\n", "Text.[^1]\n\n[^1]: Old note.\n", "See [the Old site](u) now.\n", "![Old](a.png){width=\"60%\"}\n",
      "| A | B |\n|---|---|\n| Old | two |\n", "- Old\n", "> Old\n"]) {
      const expected = source.replace("Old", () => "O\\$5ld"), before = shown(parseDocument(source, format));
      assert.equal(type(source, format, source.indexOf("Old") + 1, "$5"), expected);
      const fresh = parseDocument(expected, format);
      assert.deepEqual(math(fresh), []);
      assert.equal(shown(fresh), before.replace("Old", () => "O$5ld"));
    }
    const priced = "![Costs $5 or $6](a.png)", snapshot = parseDocument(priced, format);
    assert.equal(shown(snapshot), "Costs $5 or $6");
  });

  test(`${format}: a double quote in a label is plain text`, () => {
    for (const [source, label] of [
      ['![Old](a.png){width="60%"}', 'O"ld'],
      ['See [Old](u "A (title)") now.', 'O"ld'],
      ['See [Old](u){target="_blank"} now.', 'O"ld'],
    ]) {
      const expected = source.replace("Old", label), at = source.indexOf("Old") + 1;
      assert.equal(type(source, format, at, '"'), expected);
      const fresh = parseDocument(expected, format);
      assert.equal(shown(fresh), source[0] === "!" ? label : `See ${label} now.`);
      assert.equal(type(expected, format, at + 1, "x"), source.replace("Old", 'O"xld'));
      if (source[0] === "!") assert.deepEqual([fresh.blocks[0].role, fresh.blocks[0].to], ["figure", expected.length]);
      else {
        const link = fresh.fields[1].extents.find(extent => extent.link);
        assert.equal(expected.slice(link.from, link.to), expected.slice(4, -5));
      }
    }
    const table = parseDocument('| [a "b](u) | two |\n|---|---|\n| c | d |\n', format);
    assert.deepEqual(table.fields.map(field => field.text), ['a "b', "two", "c", "d"]);
  });
}

test("cell captions add their YAML quoting to the escape", () => {
  for (const [quote, spelled] of [['"', "\\\\$"], ["'", "\\$"]]) {
    const source = cell(quote, "Old"), at = source.indexOf("Old") + 1;
    const expected = cell(quote, `O${spelled}5 to ${spelled}6ld`);
    assert.equal(type(source, "quarto", at, "$5 to $6"), expected);
    assert.equal(edit(source, "quarto", at, at, "$5 to $6").source, expected);
    const captions = text => parseDocument(text, "quarto").fields.filter(field => field.caption).map(field => field.value ?? field.text).join("");
    assert.equal(captions(expected), "O$5 to $6ld");
    assert.equal(captions(cell(quote, "Costs $5 or $6")), "Costs $5 or $6");
    const mixed = cell(quote, `Fit $x$ from $5 or${spelled}6`);
    assert.equal(captions(mixed), "Fit  from $5 or$6");
    assert.deepEqual(math(parseDocument(mixed, "quarto")), ["$x$"]);
  }
});

test("metadata has no escape, so a dollar that would close math is refused", () => {
  const source = "---\ntitle: Costs $5\n---\n\nText.\n", at = source.indexOf("$5") + 2;
  assert.equal(parseDocument(source, "quarto").fields[0].text, "Costs $5");
  assert.equal(edit(source, "quarto", at, at, "$"), null);
  assert.equal(edit(source, "quarto", at, at, "0").source, source.replace("$5", () => "$50"));
});

test("LaTeX and Typst dollars are unchanged", () => {
  const source = String.raw`Cost \$5 and $x$ here.`;
  for (const format of ["latex", "typst"]) {
    assert.deepEqual(math(parseDocument(source, format)), ["$x$"]);
    assert.equal(type(source, format, source.indexOf("here"), "$5"), source.replace("here", () => "\\$5here"));
  }
  assert.deepEqual(math(parseDocument("Cost $5 here.", "latex")), ["$5 here."]);
});

/** The same edit, and whether the guard had to read the blocks of the whole document. */
function watchedEdit(source, format, from, to, text) {
  const snapshot = parseDocument(source, format), field = snapshot.fields.find(item => item.from <= from && to <= item.to);
  assert.ok(field, `editable text at ${from} in ${source}`);
  let whole = false;
  const blocks = new Proxy(snapshot.blocks, { get: (target, key) => { if (/^\d+$/.test(String(key))) whole = true; return target[key]; } });
  const plan = planEdit({ ...snapshot, blocks }, { kind: "replace", id: field.id, from: from - field.from, to: to - field.from, text });
  return { source: plan?.source ?? null, whole };
}

for (const newline of ["\n", "\r\n"]) {
  test(`an edited paragraph is compared alone (${newline.length})`, () => {
    for (const text of ["Costs $5 and $x$ now", "Costs $5 and\n\n6 now\n\nor 7$ more", "Costs $5 and\n \n6 now\n\t\nor 7$ more",
      "# Costs $5 now\n", "> Costs $5 now\n", "- one\n- costs $5 now\n", "| A | B |\n|---|---|\n| $5 now | 6$ |\n", "![Costs $5 now](a.png)\n",
      "```\na $x\n\nb $y\n```\n\nCosts $5 now\n"]) {
      const source = text.replaceAll("\n", newline), at = source.indexOf("now");
      for (const format of ["markdown", "quarto"]) for (const [typed, spelled] of [["x", "x"], ["$", "\\$"]]) {
        assert.deepEqual(watchedEdit(source, format, at, at, typed), { source: source.slice(0, at) + spelled + source.slice(at), whole: false }, text);
      }
    }
  });

  test(`a paragraph that reads differently alone is compared in its document (${newline.length})`, () => {
    for (const lead of ["```\nx <- 1\n\ny <- $z\n```\n", "~~~\nx <- 1\n\ny <- $z\n~~~\n", "<!-- a\n\nb $c --> ", "- one\n\n    "]) {
      const source = (lead + "Costs US$y and $ten\n").replaceAll("\n", newline), at = source.indexOf("Costs"), gap = source.indexOf(" $ten");
      for (const format of ["markdown", "quarto"]) {
        assert.deepEqual(watchedEdit(source, format, at, at, "x"), { source: source.slice(0, at) + "x" + source.slice(at), whole: true }, lead);
        assert.deepEqual(watchedEdit(source, format, gap, gap + 1, ""), { source: null, whole: true }, lead);
      }
    }
  });

  test(`joins and splits compare both paragraphs (${newline.length})`, () => {
    const run = (text, op) => {
      const snapshot = parseDocument(text.replaceAll("\n", newline), "markdown");
      return planEdit(snapshot, { ...op, id: snapshot.fields[op.field].id })?.source ?? null;
    };
    for (const gap of ["\n\n", "\n \n"]) {
      assert.equal(run(`Cost $5${gap}and more.`, { kind: "join", field: 1 }), "Cost $5and more.");
      assert.equal(run(`Cost $5${gap}and 6$ too.`, { kind: "join", field: 1 }), null);
    }
    assert.equal(run("Cost $5 and more\n", { kind: "split", field: 0, from: 8 }), "Cost $5 \n\nand more\n".replaceAll("\n", newline));
    assert.equal(run("- Cost $5 and more\n", { kind: "split", field: 0, from: 8 }), "- Cost $5 \n- and more\n".replaceAll("\n", newline));
  });
}

test("captions, metadata and padded cells are compared alone", () => {
  for (const source of [cell('"', "Costs $5 now"), "---\ntitle: Costs $5 now\n---\n\nText.\n"]) {
    const at = source.indexOf("now");
    assert.deepEqual(watchedEdit(source, "quarto", at, at, "x"), { source: source.replace("now", "xnow"), whole: false });
  }
  const table = "+----------+----+\n| $5 now   | c  |\n+----------+----+\n", at = table.indexOf("now");
  assert.deepEqual(watchedEdit(table, "markdown", at, at, "x"), { source: table.replace("now   ", "xnow  "), whole: false });
});
