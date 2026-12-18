import { orgSyntax } from "../org-language/syntax.js";
import { literalInclude } from "./includes.js";

const marks = { Bold: "strong", Italic: "em", Underline: "underline", StrikeThrough: "strike" };
const metadata = new Set(["title", "subtitle", "author", "date"]);
const affiliated = new Set(["name", "caption", "attr_html", "attr_latex", "attr_org"]);
const hidden = new Set(["Comment", "CommentBlock", "Drawer", "PropertyDrawer", "Planning", "Clock"]);

function* siblings(node) {
  for (; node; node = node.nextSibling) yield node;
}

/** Maps the shared Org syntax tree onto the existing source-backed editor blocks and fields. */
export function orgBlocks(source, { field, opaque }) {
  const tree = orgSyntax()?.parse(source);
  if (!tree?.topNode.firstChild) {
    const first = source.search(/\S/);
    return first >= 0 ? [opaque(0, source.length)] : [textBlock(source.length, source.length)];
  }

  const text = node => node ? source.slice(node.from, node.to) : "";
  const key = node => text(node.getChild("KeywordKey")).toLowerCase();
  const startLine = at => at <= 0 ? 0 : source.lastIndexOf("\n", at - 1) + 1;
  const endLine = at => {
    if (at > 0 && source[at - 1] === "\n") return at;
    const next = source.indexOf("\n", at);
    return next < 0 ? source.length : next + 1;
  };
  const contentEnd = (from, to) => from + source.slice(from, to).replace(/\r?\n$/, "").length;
  const adjacent = (before, after) => /^[ \t]*$/.test(source.slice(endLine(before.to), after.from));

  function content(from, to, node, kind, extra, styles = [], extents = []) {
    const result = [];
    const editable = (from, to) => field([{ from, to }], { kind, ...extra, marks: styles, extents })[0];
    let at = from;
    for (const child of siblings(node?.firstChild)) {
      if (child.from < at || child.from >= to || child.to > to) continue;
      if (child.from > at) result.push(editable(at, child.from));
      const mark = marks[child.name];
      const delimiters = mark || child.name === "Code" || child.name === "Verbatim" ? child.getChildren("EmphasisMark") : [];
      if (delimiters.length === 2) {
        const [open, close] = delimiters;
        if (mark) {
          const extent = { from: child.from, to: child.to, bodyFrom: open.to, bodyTo: close.from, mark };
          result.push(...content(open.to, close.from, child, kind, extra, [...new Set([...styles, mark])], [...extents, extent]));
        } else {
          const extent = { from: child.from, to: child.to, bodyFrom: open.to, bodyTo: close.from, code: "org" };
          if (open.to < close.from && !/[\r\n]/.test(source.slice(open.to, close.from))) {
            result.push(field([{ from: open.to, to: close.from }], {
              kind, ...extra, codec: "inline-code", marks: [...styles, "code"], extents: [...extents, extent],
            })[0]);
          } else {
            result.push({ ...opaque(child.from, child.to), presentation: "code", displayText: source.slice(open.to, close.from), marks: styles, extents });
          }
        }
      } else {
        const description = child.name === "Link" ? child.getChild("LinkDescription") : null;
        const field = { ...opaque(child.from, child.to), extents, marks: styles };
        if (description && !description.firstChild && /^https?:\/\//i.test(text(child.getChild("LinkTarget")))) {
          result.push({ ...field, presentation: "source-chip", displayText: text(description) });
        } else {
          result.push(field);
        }
      }
      at = child.to;
    }
    if (at < to || from === to) result.push(editable(at, to));
    return result;
  }

  function textBlock(from, to, node, kind = "prose", attrs = {}, extra = {}) {
    const bodyTo = contentEnd(from, to);
    return { kind, from, to, ...attrs, inline: content(from, bodyTo, node, kind, extra) };
  }

  function metadataBlock(node) {
    const value = node.getChild("KeywordValue"), role = key(node);
    if (!metadata.has(role) || !text(value)) return null;
    return { kind: "metadata", role, level: 1, from: node.from, to: endLine(node.to),
      inline: content(value.from, contentEnd(value.from, endLine(node.to)), value, "cell", { orgKeyword: true }) };
  }

  function figure(node, prefix) {
    const link = node.firstChild, target = link?.getChild("LinkTarget");
    if (link?.name !== "Link" || link.getChild("LinkDescription") ||
        source.slice(node.from, link.from).trim() || source.slice(link.to, node.to).trim()) return null;
    const image = /^\[\[file:([^\]\r\n]+\.(?:avif|gif|jpe?g|png|svg|webp))\]\]$/i.exec(text(link));
    if (!target || !image) return null;
    const caption = prefix.find(node => key(node) === "caption")?.getChild("KeywordValue");
    const html = prefix.find(node => key(node) === "attr_html")?.getChild("KeywordValue");
    const width = /(?:^|\s):width\s+(\d+(?:\.\d+)?%)(?=\s|$)/i.exec(text(html))?.[1];
    return { kind: "container", role: "figure", from: startLine((prefix[0] ?? node).from), to: endLine(node.to),
      image: { path: image[1], width }, children: caption ? [{ kind: "prose", caption: true, from: caption.from, to: contentEnd(caption.from, endLine(caption.to)),
        inline: content(caption.from, contentEnd(caption.from, endLine(caption.to)), caption, "cell", { orgKeyword: true }) }] : [] };
  }

  function table(node, from, to) {
    const rule = node.getChild("TableRule");
    const children = node.getChildren("TableRow").flatMap(row => {
      const header = Boolean(rule && row.from < rule.from);
      const cells = row.getChildren("TableCell").map(cell => ({ kind: "cell", from: cell.from, to: cell.to, header,
        inline: content(cell.from, cell.to, cell, "cell", { orgCell: true }) }));
      return cells.length ? [{ kind: "row", from: row.from, to: row.to, children: cells }] : [];
    });
    return children.length ? { kind: "table", from, to, children } : opaque(from, to);
  }

  function list(node) {
    return node.getChildren("ListItem").flatMap(item => {
      const bullet = item.getChild("ListBullet"), paragraph = item.getChild("Paragraph"), check = item.getChild("Checkbox");
      if (!bullet || item.getChild("ListTag")) return [opaque(startLine(item.from), endLine(item.to))];
      const from = startLine(bullet.from);
      const lead = check?.to ?? bullet.to;
      const limit = paragraph && startLine(paragraph.from) === from ? paragraph.from : contentEnd(lead, endLine(lead));
      const body = /^\s*$/.test(source.slice(lead, limit)) ? limit : lead;
      const marker = source.slice(bullet.from, check?.from ?? body);
      const line = paragraph?.from === body ? paragraph : null;
      const to = line ? endLine(line.to) : endLine(body);
      const box = /^\[([ xX/\-])\]$/.exec(text(check))?.[1];
      const task = box === undefined ? null : { box, boxAt: check.from + 1, format: "org" };
      const first = textBlock(body, to, line, "item", { marker, ...(task && { task }) }, check ? {} : { marker });
      if (check && !task) first.inline.unshift({ ...opaque(check.from, check.to), optionEnd: true });
      return [{ ...first, from }, ...parseSiblings(line ? line.nextSibling : (check ?? bullet).nextSibling)];
    });
  }

  function parseSiblings(first) {
    const result = [];
    let prefix = [];
    const flush = () => {
      for (const node of prefix) result.push(keyword(node));
      prefix = [];
    };
    for (const node of siblings(first)) {
      if (node.name === "Keyword" && affiliated.has(key(node))) {
        if (prefix.length && !adjacent(prefix.at(-1), node)) flush();
        prefix.push(node);
        continue;
      }
      if (prefix.length && adjacent(prefix.at(-1), node)) {
        const image = node.name === "Paragraph" && figure(node, prefix);
        if (image) { result.push(image); prefix = []; continue; }
      }
      flush();
      result.push(...blocks(node));
    }
    flush();
    return result;
  }

  function keyword(node) {
    const name = key(node);
    const include = literalInclude(text(node).trim(), "org")?.path;
    return metadataBlock(node) ?? { ...opaque(startLine(node.from), endLine(node.to)), ...(include && { include }),
      presentation: name === "include" ? "org-include" : name === "print_bibliography" ? "org-bibliography" : "preamble" };
  }

  function blocks(node) {
    const from = startLine(node.from), to = endLine(node.to);
    if (node.name === "Section") return parseSiblings(node.firstChild);
    if (node.name === "Keyword") return [keyword(node)];
    if (node.name === "List") return list(node);
    if (node.name === "Table") return [table(node, from, to)];
    if (node.name === "Headline") {
      const stars = node.getChild("Stars"), title = node.getChild("Title");
      if (!stars || (!title && node.getChild("Tags"))) return [opaque(from, to)];
      const body = title?.from ?? contentEnd(stars.to, to);
      const tags = node.getChild("Tags");
      const end = tags ? title.to : contentEnd(body, to);
      return [{ ...textBlock(body, end, title, "heading", { level: stars.to - stars.from }), from, to }];
    }
    if (node.name === "Paragraph") {
      const math = node.firstChild;
      if (math?.name === "DisplayMath" && !source.slice(node.from, math.from).trim() && !source.slice(math.to, node.to).trim()) {
        return [opaque(from, to)];
      }
      return [figure(node, []) ?? { ...textBlock(node.from, to, node), from, to }];
    }
    if (node.name === "Block" && node.getChild("BlockEnd")) {
      const name = text(node.getChild("BlockBegin")?.getChild("BlockName")).toLowerCase();
      if (name === "src") {
        const body = node.getChild("VerbatimBody");
        return [{ ...opaque(from, to), presentation: "org-source", displayText: text(body).replace(/(?:\r\n|\r|\n)$/, "") }];
      }
      if (name === "quote") {
        const children = parseSiblings(node.getChild("BlockBody")?.firstChild);
        if (children.length) return [{ kind: "container", role: "quote", from, to, children }];
      }
    }
    if (node.name === "FootnoteDefinition") {
      const children = parseSiblings(node.getChild("FootnoteLabel")?.nextSibling);
      if (children.length) return [{ kind: "container", role: "footnote", from, to, children }];
    }
    return [{ ...opaque(from, to), ...(hidden.has(node.name) && { presentation: "preamble" }) }];
  }

  const result = parseSiblings(tree.topNode.firstChild);
  const firstBody = result.findIndex(block => block.kind !== "metadata" && block.presentation !== "preamble");
  const header = result.slice(0, firstBody < 0 ? result.length : firstBody);
  if (header.some(block => block.kind === "metadata")) {
    const children = [];
    for (const block of header) {
      const previous = children.at(-1);
      if (block.presentation === "preamble" && previous?.presentation === "preamble") {
        children[children.length - 1] = { ...opaque(previous.from, block.to), presentation: "preamble" };
      } else children.push(block);
    }
    result.splice(0, header.length, { kind: "container", role: "front-matter",
      from: header[0].from, to: header.at(-1).to, children });
  }
  // One line separates paragraphs. Every other blank line is an editable
  // empty paragraph, and a blank run at EOF also exposes the EOF caret.
  function blanks(from, to) {
    const gap = source.slice(from, to);
    if (from === to || !/^(?:\r?\n)+$/.test(gap)) return [];
    const empty = [];
    let at = from, show = from === 0;
    for (const newline of gap.matchAll(/\r?\n/g)) {
      if (show) empty.push(textBlock(at, at));
      show = !show;
      at += newline[0].length;
    }
    if (to === source.length) empty.push(textBlock(to, to));
    return empty;
  }

  if (!result.length) return [opaque(0, source.length)];
  const withBlanks = result.flatMap((block, index) => [
    ...blanks(result[index - 1]?.to ?? 0, block.from), block,
  ]);
  withBlanks.push(...blanks(result.at(-1).to, source.length));
  return withBlanks;
}
