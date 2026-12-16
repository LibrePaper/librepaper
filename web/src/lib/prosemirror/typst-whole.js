const markerSource = (id) => `#html.elem("div", attrs: (id: "${id}"))`;

function markerHtml(id) {
  return `<div id="${id}"></div>`;
}

function findUnique(source, marker, after) {
  const at = source.indexOf(marker);
  return at >= after && source.indexOf(marker, at + marker.length) === -1 ? at : -1;
}

/**
 * Render raw Typst blocks in their document context. Marker pairs are accepted
 * only when each occurs once and in the same order as its source target.
 */
export function typstWhole(renderer, source, targets) {
  if (!targets.length) return new Map();
  const ordered = targets;
  if (ordered.some((target, i) =>
    target.from < 0 || target.to < target.from || target.to > source.length ||
    (i > 0 && target.from < ordered[i - 1].to)
  )) return new Map();

  let marked = "";
  const ids = [];
  let cursor = 0;
  ordered.forEach((target, index) => {
    if (/^\s*#(?:let|set|show|import)\b/.test(source.slice(target.from, target.to))) return;
    const before = `lp-raw-${index}-before`;
    const after = `lp-raw-${index}-after`;
    ids.push({ before, after, index });
    marked += source.slice(cursor, target.from);
    marked += markerSource(before) + "\n";
    marked += source.slice(target.from, target.to);
    marked += "\n" + markerSource(after) + "\n";
    cursor = target.to;
  });
  marked += source.slice(cursor);

  if (!ids.length) return new Map();
  const html = renderer.render(marked);
  if (!html) return new Map();
  const result = new Map();
  let scan = 0;
  for (let index = 0; index < ids.length; index++) {
    const startMarker = markerHtml(ids[index].before);
    const endMarker = markerHtml(ids[index].after);
    const start = findUnique(html, startMarker, scan);
    if (start < 0) return new Map();
    const bodyStart = start + startMarker.length;
    const end = findUnique(html, endMarker, bodyStart);
    if (end < 0) return new Map();
    result.set(ids[index].index, html.slice(bodyStart, end).trim());
    scan = end + endMarker.length;
  }
  return result;
}
