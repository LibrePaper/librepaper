// Which bibliography entries a hovered citation points at. The popup itself
// is DOM work; the lookup is a pure function over fake elements.
import assert from "node:assert/strict";
import { citationEntryIds } from "../../src/agent/citation-popup.js";

// A fake element: `parent` gives closest() its ancestry, `tag`, `classes`
// and `attrs` describe it. closest() answers only the selectors the module
// uses, each as a predicate, so the test does not depend on a CSS parser.
const isLink = (n) => n.tag === "a";
const hasClass = (n, name) => n.classes.includes(name);
const PREDICATES = {
  'a[href^="#ref-"], a.ltx_ref[href^="#bib"]': (n) =>
    isLink(n) && (n.getAttribute("href") || "").startsWith("#ref-")
    || isLink(n) && hasClass(n, "ltx_ref") && (n.getAttribute("href") || "").startsWith("#bib"),
  ".citation, cite": (n) => hasClass(n, "citation") || n.tag === "cite",
  ".citation[data-cites]": (n) => hasClass(n, "citation") && n.getAttribute("data-cites") !== null,
};

function el(tag, { classes = [], attrs = {}, parent = null } = {}) {
  const node = {
    tag,
    classes,
    parent,
    getAttribute(name) {
      if (name === "class") return classes.join(" ");
      return Object.hasOwn(attrs, name) ? attrs[name] : null;
    },
    closest(selector) {
      const test = PREDICATES[selector];
      if (!test) throw new Error(`unexpected selector: ${selector}`);
      for (let cur = node; cur; cur = cur.parent) {
        if (test(cur)) return cur;
      }
      return null;
    },
  };
  return node;
}

// A Quarto link inside a citation span resolves to its one entry.
{
  const span = el("span", { classes: ["citation"], attrs: { "data-cites": "smith2020 jones2021" } });
  const link = el("a", { attrs: { href: "#ref-smith2020" }, parent: span });
  const text = el("#text", { parent: link });
  assert.deepEqual(citationEntryIds(text), ["ref-smith2020"]);
}

// A citation span with two keys and no link resolves to both entries.
{
  const span = el("span", { classes: ["citation"], attrs: { "data-cites": "smith2020  jones2021" } });
  assert.deepEqual(citationEntryIds(span), ["ref-smith2020", "ref-jones2021"]);
}

// A LaTeXML link inside a cite resolves to its bibliography item.
{
  const cite = el("cite", { classes: ["ltx_cite"] });
  const link = el("a", { classes: ["ltx_ref"], attrs: { href: "#bib.bib1" }, parent: cite });
  assert.deepEqual(citationEntryIds(link), ["bib.bib1"]);
}

// A percent-encoded href is decoded before the lookup.
{
  const span = el("span", { classes: ["citation"] });
  const link = el("a", { attrs: { href: "#ref-M%C3%BCller2020" }, parent: span });
  assert.deepEqual(citationEntryIds(link), ["ref-Müller2020"]);
}

// A #ref- link outside any citation is an ordinary cross-reference.
{
  const para = el("p");
  const link = el("a", { attrs: { href: "#ref-smith2020" }, parent: para });
  assert.deepEqual(citationEntryIds(link), []);
}

// A malformed percent escape must not throw.
{
  const span = el("span", { classes: ["citation"] });
  const link = el("a", { attrs: { href: "#ref-%E0%A4%A" }, parent: span });
  assert.doesNotThrow(() => citationEntryIds(link));
  assert.equal(Array.isArray(citationEntryIds(link)), true);
}

// An unrelated element resolves to nothing.
{
  const para = el("p", { parent: el("body") });
  assert.deepEqual(citationEntryIds(para), []);
  assert.deepEqual(citationEntryIds(null), []);
}

console.log("citation-popup: ok");
