import { editability } from "./latex-policy.js";

const encoder = new TextEncoder();
const unsafe = "script,style,noscript,template,iframe,object,embed,input,textarea,button,select,option," +
  "math,svg,pre,kbd,samp,nav,footer,[hidden],[inert],[aria-hidden=true],[contenteditable=false]";
const quartoGenerated = ".lp-cell-output,.lp-inline-output,.lp-results-note,.cell-output,.cell-outputs," +
  ".quarto-xref,.anchorjs-link,.references,.citation,.math,.katex,[role=doc-noteref]";
const containers = "body,main,article,section,div,header,figure,aside,blockquote,ul,ol,li,dl,dt,dd," +
  "table,thead,tbody,tfoot,tr,th,td";
const blocks = containers + ",p,h1,h2,h3,h4,h5,h6,hr,pre,caption,figcaption,nav,footer";

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${stable(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function snapshot(project) {
  const { main, active = main, texts } = project;
  return stable({ main, active, texts });
}

// ASCII offsets are already UTF-16 offsets. Otherwise index only scalar
// boundaries, leaving continuation bytes invalid on both sides of the map.
function index(text) {
  if (!/[^\x00-\x7f]/.test(text)) return { length: text.length };
  const bytes = encoder.encode(text);
  const offsets = new Int32Array(bytes.length + 1).fill(-1);
  let units = 0;
  for (let i = 0; i < bytes.length;) {
    offsets[i] = units;
    const lead = bytes[i];
    i += lead < 0x80 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
    units += lead < 0xf0 ? 1 : 2;
  }
  offsets[bytes.length] = units;
  return { length: bytes.length, offsets };
}

function range({ length, offsets }, { lo, hi }) {
  if (hi > length) return null;
  const from = offsets ? offsets[lo] : lo;
  const to = offsets ? offsets[hi] : hi;
  return from >= 0 && to > from ? { from, to } : null;
}

function eligible(element) {
  if (element.namespaceURI && element.namespaceURI !== "http://www.w3.org/1999/xhtml") return false;
  if (element.matches?.(unsafe)) return false;
  const style = element.ownerDocument?.defaultView?.getComputedStyle?.(element) ?? element.style;
  return style?.display !== "none" && style?.visibility !== "hidden" &&
    style?.visibility !== "collapse" && style?.opacity !== "0";
}

function resolve(doc, row) {
  let node = row.root === "body" ? doc.body : row.root === "head" ? doc.head : null;
  if (!Array.isArray(row.path)) return null;
  for (const i of row.path) {
    if (!Number.isInteger(i) || i < 0) return null;
    node = node?.childNodes?.[i];
  }
  return node?.nodeType === 3 ? node : null;
}

// Record even rejected associations. A misplaced or read-only occurrence
// can still show that a source range is reused or an output is ambiguous.
function claim(groups, key, pair) {
  if (key == null || !Array.isArray(pair) || pair.length !== 2) return null;
  const [lo, hi] = pair;
  if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || lo < 0 || hi <= lo) return null;
  const interval = { key, lo, hi, conflict: false };
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(interval);
  return interval;
}

function markOverlaps(groups) {
  for (const group of groups.values()) {
    group.sort((a, b) => a.lo - b.lo);
    let longest;
    for (const current of group) {
      if (longest && current.lo < longest.hi) longest.conflict = current.conflict = true;
      if (!longest || current.hi > longest.hi) longest = current;
    }
  }
}

export function validate(doc, map, project, options = {}) {
  const stats = { bodyBytes: 0, associatedBytes: 0, editableBytes: 0, includedBytes: 0 };
  const runs = new Map(), body = new Map(), code = new Set();
  const quarto = /\.qmd$/i.test(project?.main);
  function visit(node) {
    if (node.nodeType === 3) {
      const indexed = index(node.data);
      stats.bodyBytes += indexed.length;
      body.set(node, indexed);
    } else if (node.nodeType === 1 && eligible(node) && (!quarto || !node.matches(quartoGenerated))) {
      // Only compiler-identified inline code can enter the editable body.
      if (node.matches?.("code")) {
        const [child] = node.childNodes;
        if (node.childNodes.length === 1 && child.nodeType === 3) code.add(child);
        return;
      }
      // Indentation at a block boundary would create an editable blank
      // paragraph. Keep spaces in prose and between inline siblings.
      const container = node.matches?.(containers);
      let boundary = container;
      for (const child of node.childNodes) {
        if (child.nodeType === 3) {
          if (boundary && !/[^\t\n\f\r ]/.test(child.data)) continue;
          boundary = false;
        } else if (container && child.nodeType === 1) {
          boundary = child.matches(blocks);
        }
        visit(child);
      }
    }
  }
  if (doc.body) visit(doc.body);
  if (!project?.texts || map?.version !== 1 || !Array.isArray(map.nodes) || !Array.isArray(map.files) ||
      map.snapshot !== snapshot(project)) return { runs, stats };

  const active = project.active ?? project.main;
  const canEdit = editability(project, options);
  const sources = new Map(), outputs = new Map(), fileIndex = new Map();
  function sourceClaim(loc) {
    if (!Number.isInteger(loc?.file) || loc.file < 0 || loc.file >= map.files.length) return null;
    const file = map.files[loc.file];
    if (typeof file !== "string" || !Object.hasOwn(project.texts, file) ||
        typeof project.texts[file] !== "string") return null;
    return claim(sources, file, loc.range);
  }
  function location(interval) {
    if (!interval) return null;
    const file = interval.key;
    if (!fileIndex.has(file)) fileIndex.set(file, index(project.texts[file]));
    const span = range(fileIndex.get(file), interval);
    return span && { file, ...span };
  }

  for (const row of map.nodes) {
    if (!Array.isArray(row?.runs)) continue;
    const node = resolve(doc, row);
    if (code.has(node) && !body.has(node) && node.data === row.text &&
        row.runs.some(run => run?.origin === "inline-code")) visit(node);
    const exact = row.root === "body" && body.has(node) && node.data === row.text;
    for (const run of row.runs) {
      const source = sourceClaim(run?.source);
      const invocation = sourceClaim(run?.invocation);
      const output = claim(outputs, node, run?.output);
      if (exact && output) Object.assign(output, { source, invocation, hasInvocation: run.invocation != null, origin: run.origin ?? "unknown" });
    }
  }
  markOverlaps(sources);
  markOverlaps(outputs);

  // Count each unambiguous output span with a verified location once, in
  // decoded body bytes. Transformed spans can differ in length from source.
  for (const [node, group] of outputs) {
    const list = [];
    for (const output of group) {
      if (output.conflict || (!output.source && !output.invocation)) continue;
      const span = range(body.get(node), output);
      if (!span) continue;
      const source = location(output.source);
      const invocation = location(output.invocation);
      const jump = invocation ?? source;
      if (!jump) continue;
      const titleHeading = output.origin === "q2-title" ? node.parentElement : null;
      const titleSection = titleHeading?.parentElement;
      const title = quarto && source?.file === project.main && titleHeading?.matches("h1") &&
        titleHeading.childNodes.length === 1 && titleSection?.matches("section.section.level1") &&
        titleSection.firstElementChild === titleHeading && doc.body?.firstElementChild === titleSection;
      const literal = (output.origin === "literal" || title) && source != null;
      if (literal && node.data.slice(span.from, span.to) !==
          project.texts[source.file].slice(source.from, source.to)) continue;
      const inlineCode = output.origin === "inline-code" && source != null &&
        source.file === active && codeSource(project, source, node, span);
      const editable = source != null && source.file === active && !output.source.conflict &&
        (code.has(node) ? inlineCode : title || canEdit(node, output, span, source, invocation));
      // Typst collapses horizontal whitespace in HTML. Its unique compiler
      // span can participate in a mark selection as a whole, never as text.
      const markSpace = source != null && source.file === active && /\.typ$/i.test(active) &&
        !output.source.conflict && !output.hasInvocation && output.origin === "transformed" &&
        node.data.slice(span.from, span.to) === " " && /^ {2,}$/.test(project.texts[active].slice(source.from, source.to));
      const glyphEdit = source != null && source.file === active && !output.source.conflict &&
        !output.hasInvocation && output.origin === "transformed"
        ? transformedGlyphEdit(project.texts[source.file].slice(source.from, source.to), node.data.slice(span.from, span.to), source)
        : null;
      const origin = editable && output.origin === "definition" ? "argument" : output.origin;
      list.push({ start: span.from, end: span.to, ...(source ?? jump), origin, editable, jump,
        ...(invocation ? { invocation } : {}),
        ...(markSpace ? { markSpace: true } : {}),
        ...(glyphEdit ? { glyphEdit } : {}),
        ...((origin === "argument" || title) && editable ? { protectEmpty: true } : {}),
        ...(inlineCode && editable ? { inlineCode: true } : {}) });
      stats.associatedBytes += output.hi - output.lo;
      if (editable) stats.editableBytes += output.hi - output.lo;
      // An entry document can consist solely of includes. Its verified
      // foreign literals can be displayed but never authorize a local edit.
      if (active === project.main && literal && source.file !== active)
        stats.includedBytes += output.hi - output.lo;
    }
    if (list.length) runs.set(node, list);
  }
  return { runs, stats };
}

// Only permit deletion when the compiler's transformed glyph has one exact,
// invocation-free source spelling. Never infer an origin from a text search.
const knownGlyphs = new Map([
    ["\\%", "%"], ["\\&", "&"], ["\\#", "#"], ["\\_", "_"], ["\\$", "$"],
    ["--", "–"], ["---", "—"], ["``", "“"], ["''", "”"], ["...", "…"],
  ]);
function transformedGlyphEdit(raw, rendered, source) {
  if (knownGlyphs.get(raw) !== rendered &&
      !(raw === "'" && /^[‘’]$/.test(rendered)) &&
      !(raw === '"' && /^[“”]$/.test(rendered))) return null;
  return { file: source.file, from: source.from, to: source.to, insert: "", expected: raw, rendered };
}

function codeSource(project, source, node, span) {
  const file = source.file.toLowerCase();
  if (!/\.(?:md|markdown|qmd|typ|org)$/.test(file) || node.parentElement?.localName !== "code") return false;
  const text = node.data.slice(span.from, span.to);
  if (!text || text !== node.data || /[\x60\r\n]/.test(text) ||
      text !== project.texts[source.file].slice(source.from, source.to)) return false;
  const original = project.texts[source.file], from = source.from, to = source.to;
  const delimiter = original[from - 1];
  if (file.endsWith(".org") ? delimiter !== "=" && delimiter !== "~" : delimiter !== "`") return false;
  return original[to] === delimiter && original[from - 2] !== delimiter && original[to + 1] !== delimiter;
}
