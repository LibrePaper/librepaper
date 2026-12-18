const headingSelector = "h1, h2, h3, h4, h5, h6";

/** @param {Element} scroller @param {ParentNode} scope @param {Set<string>|null} [wanted] */
function* headings(scroller, scope, wanted = null) {
  const origin = scroller === document.scrollingElement
    ? 0
    : scroller.getBoundingClientRect().top + scroller.clientTop;
  for (const heading of scope.querySelectorAll(headingSelector)) {
    if (heading.closest("nav, [hidden], [aria-hidden='true']")) continue;
    const text = (heading.textContent ?? "")
      .normalize("NFKC")
      .replace(/^\s*\d+(?:\.\d+)*(?:[.)])?\s+/u, "")
      .replace(/\s+/gu, " ")
      .trim()
      .toLowerCase();
    if (!text || text.length > 512 || (wanted && !wanted.has(text)) || !heading.getClientRects().length) continue;
    yield { text, offset: heading.getBoundingClientRect().top - origin };
  }
}

/** @typedef {{ text: string, offset: number }} ScrollHeading */

/** @param {Element} scroller @param {ParentNode} scope */
export function surroundingHeadings(scroller, scope) {
  /** @type {ScrollHeading[]} */
  const nearby = [];
  let before;
  for (const heading of headings(scroller, scope)) {
    if (heading.offset > 0) {
      if (before) nearby.push(before);
      nearby.push(heading);
      return nearby;
    }
    before = heading;
  }
  if (before) nearby.push(before);
  return nearby;
}

/**
 * @param {Element} scroller
 * @param {ParentNode} scope
 * @param {number} progress
 * @param {ScrollHeading[]} [anchors]
 */
export function linkedScrollTop(scroller, scope, progress, anchors = []) {
  const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const fallback = Math.max(0, Math.min(1, progress)) * max;
  if (!anchors.length || fallback === 0 || fallback === max) return fallback;

  const candidates = Array.from(headings(scroller, scope, new Set(anchors.map(a => a.text))));
  const matches = anchors.flatMap(anchor => {
    let nearest;
    let distance = Infinity;
    for (const candidate of candidates) {
      if (candidate.text !== anchor.text) continue;
      const top = scroller.scrollTop + candidate.offset;
      const difference = Math.abs(top - anchor.offset - fallback);
      if (difference < distance) {
        nearest = top;
        distance = difference;
      }
    }
    return nearest === undefined ? [] : [{ target: nearest, source: anchor.offset }];
  });

  const [before, after] = matches;
  if (!before) return fallback;

  let top = before.target - before.source;
  if (after && before.source <= 0 && after.source > 0 && after.target > before.target) {
    const fraction = -before.source / (after.source - before.source);
    top = before.target + fraction * (after.target - before.target);
  } else if (after && Math.abs(after.source) < Math.abs(before.source)) {
    top = after.target - after.source;
  }
  return Math.max(0, Math.min(max, top));
}
