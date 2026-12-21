import assert from "node:assert/strict";
import { styleDelimiter } from "../../../src/lib/prosemirror-shared/styles.js";

const cases = [];
const labels = { strong: "Bold", em: "Italic", sup: "Superscript", sub: "Subscript" };
const names = { strong: "strong", em: "em", sup: "superscript", sub: "subscript" };

// Check both sides of every style boundary. PM can split the same semantic
// mark over multiple DOM nodes, so comparing outerHTML would be misleading.
async function inspect(paper, words) {
  const paragraph = paper.locator("p").filter({ hasText: "Today " }).first();
  await paragraph.waitFor({ timeout: 2500 });
  const observed = await paragraph.evaluate(el => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const spans = [];
    for (let node; (node = walker.nextNode());) {
      const marks = ["strong", "em", "sup", "sub"].filter(tag => node.parentElement.closest(tag));
      for (const ch of node.data) if (!/\s/.test(ch)) spans.push([ch, marks.join()]);
    }
    return spans;
  });
  const wanted = words.flatMap(([word, ...marks]) =>
    Array.from(word, ch => [ch, Object.keys(labels).filter(tag => marks.includes(tag)).join()]));
  assert.deepEqual(observed, wanted);
}

for (const format of ["markdown", "quarto", "latex", "typst", "html"]) {
  const body = text => format === "html" ? "<p>Today " + text + " again.</p>" : "Today " + text + " again.";
  const mark = (tag, text) => {
    if (format === "html" || (format === "markdown" && ["sup", "sub"].includes(tag)))
      return "<" + tag + ">" + text + "</" + tag + ">";
    const [open, close] = styleDelimiter(format, names[tag]);
    return open + text + close;
  };
  const b = text => mark("strong", text), i = text => mark("em", text), sub = text => mark("sub", text);
  function add(id, before, after, run, ...words) {
    cases.push({
      id: "marks-" + id, format, body: body(before),
      expected: Array.isArray(after) ? source => after.some(text => source.includes(body(text))) : body(after),
      run,
      check: async ({ paper }) => inspect(paper, [["Today"], ...words, ["again."]]),
    });
  }
  const apply = (tag, text = "Beta", reverse = false) => async ({ select, button }) => {
    if (reverse) await select(text, text.length, 0);
    else await select(text);
    await button(labels[tag]);
  };
  for (const tag of Object.keys(labels)) {
    const wrapped = mark(tag, "Beta");
    add(tag + "-backward", "Beta", wrapped, apply(tag, "Beta", true), ["Beta", tag]);
    add(tag + "-remove", wrapped, "Beta", apply(tag), ["Beta"]);
  }

  for (const [ch, tag] of [["b", "strong"], ["i", "em"]]) {
    add(tag + "-shortcut", "Beta", mark(tag, "Beta"), async ({ select, key }) => {
      await select("Beta");
      await key("Control+" + ch);
    }, ["Beta", tag]);
  }
  add("mid-bold-italic", b("Alpha Beta Gamma"), b("Alpha " + i("Beta") + " Gamma"), apply("em"),
    ["Alpha", "strong"], ["Beta", "strong", "em"], ["Gamma", "strong"]);
  add("mid-bold-remove", b("Alpha Beta Gamma"), [
    b("Alpha") + " Beta " + b("Gamma"), b("Alpha ") + "Beta" + b(" Gamma"),
  ], apply("strong"),
    ["Alpha", "strong"], ["Beta"], ["Gamma", "strong"]);
  add("bold-sub-italic", b("Alpha " + sub("Beta") + " Gamma"),
    [b("Alpha " + sub(i("Beta")) + " Gamma"), b("Alpha " + i(sub("Beta")) + " Gamma")],
    apply("em"), ["Alpha", "strong"], ["Beta", "strong", "sub", "em"], ["Gamma", "strong"]);
  add("bold-add-sub", b("Alpha Beta Gamma"), b("Alpha " + sub("Beta") + " Gamma"), apply("sub"),
    ["Alpha", "strong"], ["Beta", "strong", "sub"], ["Gamma", "strong"]);
  add("sub-to-super", sub("Beta"), mark("sup", "Beta"), apply("sup"), ["Beta", "sup"]);
  add("cross-emphasis", "Alpha " + i("Beta") + " Gamma", b("Alpha " + i("Beta") + " Gamma"),
    apply("strong", "Alpha Beta Gamma"), ["Alpha", "strong"], ["Beta", "strong", "em"], ["Gamma", "strong"]);
  add("mixed-bold", "Alpha " + b("Beta") + " Gamma", b("Alpha Beta Gamma"),
    apply("strong", "Alpha Beta Gamma"), ["Alpha", "strong"], ["Beta", "strong"], ["Gamma", "strong"]);
  add("type-inside-italic", i("Beta"), i("BeNewta"), async ({ select, type }) => {
    await select("Beta", 2, 2);
    await type("New");
  }, ["BeNewta", "em"]);
  add("pending-italic", "Beta, result", "Beta, " + i("New") + " result", async ({ select, button, type }) => {
    await select("Beta,", 5, 5);
    await button("Italic");
    await type(" New");
  }, ["Beta,"], ["New", "em"], ["result"]);

  const url = "https://example.org/";
  const link = text => format === "html" ? '<a href="' + url + '">' + text + '</a>'
    : format === "latex" ? "\\href{" + url + "}{" + text + "}"
    : format === "typst" ? '#link("' + url + '")[' + text + ']'
    : "[" + text + "](" + url + ")";
  add("link-label", link("Alpha Beta Gamma"), link("Alpha " + b("Beta") + " Gamma"),
    apply("strong"), ["Alpha"], ["Beta", "strong"], ["Gamma"]);
}

export default cases;
