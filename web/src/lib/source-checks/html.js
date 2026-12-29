// HTML checks for the source editor. They flag two mistakes that a page is
// likely to hold while it is typed: a tag that is never closed, and a closing
// tag that matches nothing open. Lezer's HTML grammar recovers from both, so
// the tree shows an unclosed tag as an Element with no CloseTag child, and a
// stray close as a MismatchedCloseTag node. Anything less certain is left alone.

/** @typedef {import("@lezer/common").Tree} Tree */
/** @typedef {import("@lezer/common").SyntaxNode} SyntaxNode */
/** @typedef {{ code: "unclosed-tag" | "unexpected-close", from: number, to: number, name: string }} HtmlProblem */
/** @typedef {{ kind: "unclosed" | "close", name: string, from: number, to: number }} HtmlEvent */

// Elements that HTML lets stay without an end tag: the end tag is optional, or
// the element has none. Leaving one open is not a mistake.
const NO_END_TAG = new Set([
  "html", "head", "body", "p", "li", "dt", "dd", "tr", "td", "th", "thead", "tbody",
  "tfoot", "caption", "colgroup", "option", "optgroup", "rt", "rp",
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
  "param", "source", "track", "wbr",
]);

// Browsers accept a stray </p> or </br>, and a </p> after a block that already
// closed its paragraph is common, so neither is reported.
const TOLERATED_CLOSE = new Set(["p", "br"]);

// The content of these is raw text or foreign markup, not HTML elements. Their
// own tags are still checked; what is inside them is not.
const OPAQUE = new Set(["script", "style", "svg", "math"]);

// Template syntax can open a tag in one branch and close it in another, so a
// template is never checked.
const TEMPLATE = /\{%|\{\{|<%|<\?php/;

/**
 * The lower-case name of a tag's TagName child, and where it ends.
 * @param {SyntaxNode} tag
 * @param {string} text
 * @returns {{ name: string, end: number } | null}
 */
function tagName(tag, text) {
  const node = tag.getChild("TagName");
  if (!node || node.to <= node.from) return null;
  return { name: text.slice(node.from, node.to).toLowerCase(), end: node.to };
}

/**
 * Unclosed tags and stray closing tags in an HTML tree.
 * @param {Tree} tree
 * @param {string} text
 * @returns {HtmlProblem[]}
 */
export function htmlProblems(tree, text) {
  if (TEMPLATE.test(text)) return [];

  // Tree order is document order, so the events come in position order.
  /** @type {HtmlEvent[]} */
  const events = [];
  tree.iterate({
    enter(ref) {
      if (ref.name === "Element") {
        const open = ref.node.firstChild;
        const tag = open?.name === "OpenTag" ? tagName(open, text) : null;
        if (!open || !tag) return;
        const selfClosing = text.slice(open.to - 2, open.to) === "/>";
        const closed = ref.node.lastChild?.name === "CloseTag";
        if (!closed && !selfClosing && !NO_END_TAG.has(tag.name)) {
          events.push({ kind: "unclosed", name: tag.name, from: open.from, to: tag.end });
        }
        if (OPAQUE.has(tag.name)) return false;
        return;
      }
      if (ref.name === "MismatchedCloseTag") {
        const tag = tagName(ref.node, text);
        if (tag && !TOLERATED_CLOSE.has(tag.name)) {
          events.push({ kind: "close", name: tag.name, from: ref.from, to: tag.end });
        }
        return false;
      }
    },
  });

  // A badly nested pair, such as <b><i>x</b></i>, shows as an unclosed <b> and
  // a stray </b> after it. Drop each stray close that pairs with an earlier
  // unclosed tag of its name, so the pair gives one problem.
  // Several unclosed tags of one name are nested inside each other, and the
  // outer ones can look unclosed only because the parser gave them the inner
  // one's close. So report the innermost, the last one in the document.
  const pending = new Map();
  const innermost = new Map();
  /** @type {HtmlProblem[]} */
  const problems = [];
  for (const event of events) {
    const count = pending.get(event.name) ?? 0;
    if (event.kind === "unclosed") {
      pending.set(event.name, count + 1);
      innermost.set(event.name, event);
    } else if (count > 0) {
      pending.set(event.name, count - 1);
    } else {
      problems.push({ code: "unexpected-close", name: event.name, from: event.from, to: event.to });
    }
  }
  for (const event of innermost.values()) {
    problems.push({ code: "unclosed-tag", name: event.name, from: event.from, to: event.to });
  }
  return problems.sort((a, b) => a.from - b.from);
}
