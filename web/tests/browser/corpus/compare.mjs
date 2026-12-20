const selectors = {
  heading: "h1,h2,h3,h4,h5,h6",
  listItem: "li, p[data-kind='item']",
  table: "table:not(.ltx_equation,.ltx_equationgroup,.ltx_eqn_table)",
  equation: ".pmv2-rendered-math, .katex-display, .MathJax_Display, math, .equation",
  citation: "cite, .citation, [role='doc-biblioref'], .ltx_cite, .pmv2-resolved[title*='cite']",
  figure: ".pmv2-figure, figure:not(.ltx_table), .figure",
};

function textOf(root) {
  return (root?.innerText ?? root?.textContent ?? "").replace(/\s+/g, " ").trim();
}

function measure(root) {
  const counts = Object.fromEntries(Object.entries(selectors).map(([key, selector]) => {
    const matches = [...root.querySelectorAll(selector)];
    if (key === "equation" || key === "citation") return [key, matches.filter(node => !node.parentElement?.closest(selector)).length];
    return [key, matches.length];
  }));
  return { text: textOf(root), counts };
}

export function compare(html, visualRoot) {
  const parsed = new DOMParser().parseFromString(String(html), "text/html");
  parsed.querySelectorAll("style,script,template").forEach((node) => node.remove());
  // An opaque source block can contain the entire manuscript. Including its
  // raw TeX would give a good score even if Visual drew no paragraphs at all.
  const rendered = (visualRoot.querySelector(".pmv2-content") ?? visualRoot).cloneNode(true);
  const raw = rendered.querySelectorAll("pre.pmv2-opaque:not(.pmv2-rendered-math,.pmv2-rendered-typst-block,.pmv2-rendered-latex-block,.pmv2-code-block)");
  raw.forEach(node => node.replaceWith(" "));
  rendered.querySelectorAll(".katex-html, .pmv2-link-source, annotation").forEach(node => node.remove());
  parsed.querySelectorAll(".ltx_page_footer,.ltx_nodisplay,annotation").forEach(node => node.remove());
  for (const root of [rendered, parsed.body]) {
    for (const node of root.querySelectorAll("p,h1,h2,h3,h4,h5,h6,li,td,th,div,br")) node.after(" ");
  }
  const visual = measure(rendered);
  const preview = measure(parsed.body);
  const { recall, precision, text } = overlap(visual.text, preview.text);
  return {
    recall, precision, sourceBlocksExcluded: raw.length,
    counts: {
      visual: visual.counts,
      preview: preview.counts,
      delta: Object.fromEntries(Object.keys(selectors).map((key) => [key, preview.counts[key] - visual.counts[key]])),
    },
    text,
  };
}

export function overlap(visualText, previewText) {
  const norm = (s) => s.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const expected = norm(visualText).split(/\s+/).filter(Boolean);
  const actual = norm(previewText).split(/\s+/).filter(Boolean);
  const remaining = new Map();
  for (const word of actual) remaining.set(word, (remaining.get(word) ?? 0) + 1);
  let matched = 0;
  for (const word of expected) {
    const n = remaining.get(word) ?? 0;
    if (n) { matched++; remaining.set(word, n - 1); }
  }
  const previewWords = actual.length;
  const recall = previewWords ? matched / previewWords : null;
  const precision = expected.length ? matched / expected.length : null;
  return { recall, precision, text: { visualWords: expected.length, previewWords, matchedWords: matched } };
}
