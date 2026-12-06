// Tidies the HTML that LaTeXML writes, as Pandoc reads it into JSON, so that
// the Word file it makes is a document rather than a layout. Lists lose their
// default markers, bibliography entries and equations become paragraphs,
// footnotes become Word notes, table floats take their captions, and the
// title block moves into the metadata. Nothing here touches the DOM.

const SPACE = { t: "Space" };
const DEFAULT_ITEM = /\.i\d+$/;
const SPACES = new Set(["Space", "SoftBreak"]);

/// Pandoc reads a bare <pre> as text with line breaks and makes a code block
/// only of <pre><code>, so each LaTeXML verbatim block gets its <code>.
export function latexmlHtmlForPandoc(html) {
  return html.replace(/(<pre\b[^>]*\bltx_verbatim\b[^>]*>)([\s\S]*?)<\/pre>/g, "$1<code>$2</code></pre>");
}

/// Rewrites a parsed Pandoc JSON document for Word. The input is not changed.
export function latexmlForWord(doc) {
  const copy = structuredClone(doc);
  const found = {};
  const blocks = walk(copy.blocks, found);
  const meta = { ...copy.meta };
  delete meta.viewport;
  if (found.title) meta.title = { t: "MetaInlines", c: found.title };
  else delete meta.title;
  if (found.authors) meta.author = { t: "MetaList", c: found.authors.map((c) => ({ t: "MetaInlines", c })) };
  if (found.date) meta.date = { t: "MetaInlines", c: found.date };
  if (found.abstract) meta.abstract = { t: "MetaBlocks", c: found.abstract };
  return { ...copy, meta, blocks };
}

// Children first, then the rule for the node itself. A rule returns a node, a
// list of nodes that replaces it in a list (or nothing, to remove it).
function walk(value, found) {
  if (Array.isArray(value)) {
    return runIns(value.flatMap((v) => (isNode(v) ? [].concat(walkNode(v, found)) : [walk(v, found)])));
  }
  return isNode(value) ? walkNode(value, found) : value;
}

function walkNode(node, found) {
  const kids = "c" in node ? { ...node, c: walk(node.c, found) } : node;
  return rewrite(kids, found);
}

function rewrite(node, found) {
  const classes = classesOf(node);
  if (node.t === "Span") {
    if (classes.includes("ltx_bib_cited")) return [];
    if (classes.includes("ltx_note")) return footnote(node);
    if (classes.includes("ltx_font_typewriter") && isPlain(node.c[1])) return { t: "Code", c: [["", [], []], plainText(node.c[1])] };
  }
  if (node.t === "BulletList" || node.t === "OrderedList") return list(node);
  if (node.t === "Table" && classes.includes("ltx_eqn_table")) return equations(node);
  if (node.t === "Table") return spanRows(node);
  if (node.t === "Figure" && classes.includes("ltx_table")) return tableFloat(node);
  if (node.t === "Header" && classes.includes("ltx_title_document")) {
    found.title = node.c[2];
    return [];
  }
  if (node.t === "Div" && classes.includes("ltx_authors")) {
    found.authors = findAll(node.c[1], (n) => n.t === "Span" && classesOf(n).includes("ltx_creator")).map(author);
    return [];
  }
  if (node.t === "Div" && classes.includes("ltx_dates")) {
    found.date = trimInlines(node.c[1].flatMap(textOf));
    return [];
  }
  if (node.t === "Div" && classes.includes("ltx_abstract")) {
    found.abstract = node.c[1].filter((b) => !(b.t === "Header" && classesOf(b).includes("ltx_title_abstract")));
    return [];
  }
  return node;
}

// A list item is a Plain whose first inline is a Span with the item's id and
// the marker inside it. Returns null for any other shape.
function markerOf(item) {
  const first = item[0];
  const outer = first && (first.t === "Plain" || first.t === "Para") ? first.c[0] : null;
  if (!outer || outer.t !== "Span") return null;
  const tag = outer.c[1][0];
  if (!tag || tag.t !== "Span") return null;
  const id = outer.c[0][0];
  const body = [...outer.c[1].slice(1), ...first.c.slice(1)];
  if (classesOf(tag).includes("ltx_tag_bibitem")) return { id, tag, body, bib: true, explicit: true };
  if (!classesOf(tag).includes("ltx_tag_item")) return null;
  return { id, tag, body, bib: false, explicit: id ? !DEFAULT_ITEM.test(id) : false };
}

// The item's paragraph starts with its anchor and, for an explicit label, the
// label and a space. Its LaTeXML paragraph wrappers are unwrapped.
function itemBlocks(item, marker) {
  const head = [
    ...(marker.id ? [anchor(marker.id)] : []),
    ...(marker.explicit ? [...marker.tag.c[1], SPACE] : []),
    ...trimInlines(marker.body),
  ];
  const rest = item.slice(1).flatMap((b) => (b.t === "Div" && classesOf(b).includes("ltx_para") ? b.c[1] : [b]));
  if (head.length === 0) return rest;
  const first = rest[0];
  if (first && (first.t === "Para" || first.t === "Plain")) {
    return [{ ...first, c: [...head, ...first.c] }, ...rest.slice(1)];
  }
  return [{ t: "Para", c: head }, ...rest];
}

function list(node) {
  const bullet = node.t === "BulletList";
  const items = bullet ? node.c : node.c[1];
  const markers = items.map(markerOf);
  // A bibliography is a list of entries, each a paragraph with its label.
  if (markers.length && markers.every((m) => m?.bib)) return items.flatMap((item, i) => itemBlocks(item, markers[i]));
  const rewritten = items.map((item, i) => (markers[i] ? itemBlocks(item, markers[i]) : item));
  // Labels stand in for the bullets, so a list of only labels is no list.
  if (bullet && markers.length && markers.every((m) => m?.explicit)) return rewritten.flat();
  return { ...node, c: bullet ? rewritten : [node.c[0], rewritten] };
}

// A footnote is the mark, then a note holding the same mark and the text.
function footnote(node) {
  const mark = node.c[1].find((n) => n.t === "Superscript");
  const content = findAll(node, (n) => n.t === "Span" && classesOf(n).includes("ltx_note_content"))[0];
  if (!mark || !content) return node;
  const markKey = JSON.stringify(mark.c);
  const inlines = content.c[1].filter((n) => !(n.t === "Superscript" && JSON.stringify(n.c) === markKey)
    && !(n.t === "Span" && classesOf(n).some((c) => c === "ltx_tag_note" || c === "ltx_note_type")));
  return { t: "Note", c: [{ t: "Para", c: trimInlines(inlines) }] };
}

// An author is the name, then the affiliations, then any \thanks note as a
// Word note. Each author's inlines are one entry of the metadata list.
function author(creator) {
  const name = findAll(creator, (n) => n.t === "Span" && classesOf(n).includes("ltx_personname"))[0];
  const affiliations = findAll(creator, (n) => n.t === "Span" && classesOf(n).includes("ltx_role_affiliation"))
    .flatMap((a) => [{ t: "Str", c: "," }, SPACE, ...trimInlines(withoutLabels(a.c[1]))]);
  const notes = findAll(creator, (n) => n.t === "Note");
  return [...trimInlines(name ? name.c[1] : []), ...affiliations, ...notes];
}

// LaTeXML labels each contact ("Affiliation: "), which the Word file does not need.
function withoutLabels(list) {
  return list.filter((n) => !(n.t === "Span" && classesOf(n).includes("ltx_contact_name")));
}

// An equation table has a row per equation. Each row becomes a paragraph with
// its math and number as one display formula, under the table's id so
// references still land. An align group's cells join into one formula.
function equations(node) {
  const [attr, , , head, bodies] = node.c;
  const rows = [...head[1], ...bodies.flatMap((b) => [...b[2], ...b[3]])];
  const paras = rows.map((row) => {
    const cells = row[1];
    const tex = findAll(cells, (n) => n.t === "Math").map((m) => m.c[1]);
    const tag = findAll(cells, (n) => n.t === "Span" && classesOf(n).includes("ltx_tag_equation"))[0];
    const inlines = [
      ...(row[0][0] ? [anchor(row[0][0])] : []),
      // Word sets display math in a paragraph of its own, so the number goes
      // inside the formula to stay on its line.
      ...(tex.length ? [{ t: "Math", c: [{ t: "DisplayMath" }, tex.join(" ") + (tag ? ` \\qquad ${plainText(tag.c[1])}` : "")] }]
        : tag ? tag.c[1] : []),
    ];
    return { t: "Para", c: inlines };
  });
  return attr[0] ? { t: "Div", c: [[attr[0], [], []], paras] } : paras;
}

// Word ignores a cell's row span, so the cells under a spanning cell would shift
// left. Each spanning cell becomes one row tall, and an empty cell stands in for
// it in the rows below, within the same row group (head, each body, foot).
function spanRows(table) {
  const [attr, caption, colspecs, head, bodies, foot] = table.c;
  return {
    ...table,
    c: [attr, caption, colspecs,
      [head[0], fillRows(head[1])],
      bodies.map((b) => [b[0], b[1], fillRows(b[2]), fillRows(b[3])]),
      [foot[0], fillRows(foot[1])]],
  };
}

function fillRows(rows) {
  const owed = rows.map(() => []);
  return rows.map((row, r) => {
    const out = [];
    let col = 0;
    const place = (k) => {
      const [f] = owed[r].splice(k, 1);
      out.push([["", [], []], { t: "AlignDefault" }, 1, f.span, []]);
      col += f.span;
    };
    const fillAt = () => {
      for (let k = owed[r].findIndex((f) => f.col <= col); k >= 0; k = owed[r].findIndex((f) => f.col <= col)) place(k);
    };
    for (const cell of row[1]) {
      fillAt();
      const [cellAttr, align, rowSpan, colSpan, blocks] = cell;
      for (let n = 1; n < rowSpan && r + n < rows.length; n += 1) owed[r + n].push({ col, span: colSpan });
      out.push(rowSpan > 1 ? [cellAttr, align, 1, colSpan, blocks] : cell);
      col += colSpan;
    }
    owed[r].sort((a, b) => a.col - b.col);
    while (owed[r].length) place(0);
    return [row[0], out];
  });
}

// A table float is a Figure around one Table. The Table takes the caption,
// and the figure's id when the table has none.
function tableFloat(node) {
  const [figAttr, caption, blocks] = node.c;
  const tables = tablesIn(blocks);
  if (tables.length !== 1) return node;
  const table = tables[0];
  const id = table.c[0][0] || figAttr[0];
  return { ...table, c: [[id, table.c[0][1], table.c[0][2]], caption, ...table.c.slice(2)] };
}

function tablesIn(blocks) {
  return blocks.flatMap((b) => (b.t === "Table" ? [b] : b.t === "Div" ? tablesIn(b.c[1]) : []));
}

// LaTeXML writes a theorem or proof heading as a block of its own. It moves
// into the paragraph that follows, in bold or italic, so Word's navigation pane
// lists only sections.
function runIns(blocks) {
  if (!blocks.some(isRunIn)) return blocks;
  const out = [];
  let lead = null;
  for (const b of blocks) {
    if (lead) {
      const merged = leadIn([b], [...lead, SPACE]);
      lead = null;
      if (merged) {
        out.push(...merged);
        continue;
      }
      out.push({ t: "Para", c: lead });
    }
    if (isRunIn(b)) {
      lead = runInLead(b);
      continue;
    }
    out.push(b);
  }
  if (lead) out.push({ t: "Para", c: lead });
  return out;
}

function leadIn(blocks, lead) {
  const [b, ...rest] = blocks;
  if (!b) return null;
  if (b.t === "Para" || b.t === "Plain") return [{ ...b, c: [...lead, ...b.c] }, ...rest];
  if (b.t === "Div" && classesOf(b).includes("ltx_para")) {
    const inner = leadIn(b.c[1], lead);
    return inner && [{ ...b, c: [b.c[0], inner] }, ...rest];
  }
  return null;
}

function isRunIn(b) {
  const classes = b && b.t === "Header" ? classesOf(b) : [];
  return classes.includes("ltx_runin") && (classes.includes("ltx_title_theorem") || classes.includes("ltx_title_proof"));
}

function runInLead(header) {
  const [, attr, inlines] = header.c;
  const emphasis = attr[1].includes("ltx_title_proof") ? "Emph" : "Strong";
  return [...(attr[0] ? [anchor(attr[0])] : []), { t: emphasis, c: inlines }];
}

function isPlain(list) {
  return list.every((n) => n.t === "Str" || n.t === "Space" || n.t === "SoftBreak");
}

// The text of inlines, with line breaks kept as newlines.
function plainText(list) {
  return list.map((n) => {
    if (n.t === "Str") return n.c;
    if (n.t === "Space" || n.t === "SoftBreak") return " ";
    if (n.t === "LineBreak") return "\n";
    return plainText(n.t === "Span" ? n.c[1] : n.c);
  }).join("");
}

function isNode(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v) && typeof v.t === "string";
}

function classesOf(node) {
  const attr = node.t === "Header" ? node.c?.[1] : node.c?.[0];
  return Array.isArray(attr) && Array.isArray(attr[1]) ? attr[1] : [];
}

function findAll(value, test, out = []) {
  if (Array.isArray(value)) value.forEach((v) => findAll(v, test, out));
  else if (isNode(value)) {
    if (test(value)) out.push(value);
    findAll(value.c, test, out);
  }
  return out;
}

function textOf(block) {
  return block.t === "Plain" || block.t === "Para" ? block.c : [];
}

// Drops the spaces at either end of a run of inlines, looking into a Span at
// either end, since LaTeXML wraps the text of a bibliography entry in one.
function trimInlines(list) {
  const out = [...list];
  while (out.length && SPACES.has(out[0].t)) out.shift();
  while (out.length && SPACES.has(out.at(-1).t)) out.pop();
  if (out.length && out[0].t === "Span") out[0] = { ...out[0], c: [out[0].c[0], trimInlines(out[0].c[1])] };
  const last = out.length - 1;
  if (last >= 0 && out[last].t === "Span") out[last] = { ...out[last], c: [out[last].c[0], trimInlines(out[last].c[1])] };
  return out;
}

function anchor(id) {
  return { t: "Span", c: [[id, [], []], []] };
}
