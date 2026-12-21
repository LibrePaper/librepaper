// Worker only. parse5 never executes scripts or fetches a page's resources.
import { parse, parseFragment } from "parse5";
import { DecodingMode, EntityDecoder, htmlDecodeTree } from "entities/decode";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const bytes = value => encoder.encode(value).length;
const opaque = new Set(["script", "style", "noscript", "template", "iframe", "textarea", "xmp", "noembed", "noframes", "plaintext"]);

// Decode each interval independently. If a boundary splits an entity or a
// CRLF pair, the concatenated result must still equal the parsed text node.
function decode(raw) {
  if (!raw.includes("&") && !raw.includes("<")) return raw.replace(/\r\n?/g, "\n");
  const children = parseFragment(raw).childNodes;
  return children.every(n => "value" in n) ? children.map(n => "value" in n ? n.value : "").join("") : null;
}

function page(html) {
  const doc = parse(html, { sourceCodeLocationInfo: true });
  const root = doc.childNodes.find(n => "tagName" in n && n.tagName === "html");
  const records = [];
  function visit(el, path, anchor, parents, start, end) {
    if (opaque.has(el.tagName)) return;
    const loc = el.sourceCodeLocation;
    if (loc?.startTag) start = Math.max(start, loc.startTag.endOffset);
    if (loc?.endTag) end = Math.min(end, loc.endTag.startOffset);
    for (const [i, child] of el.childNodes.entries()) {
      const next = path.concat(i);
      if (child.tagName) {
        visit(child, next, anchor, parents + "/" + child.tagName, start, end);
      } else if (child.nodeName === "#text") {
        const where = child.sourceCodeLocation;
        if (!where || where.startOffset < start || where.endOffset > end || where.startOffset >= where.endOffset) continue;
        const previous = el.childNodes[i - 1]?.sourceCodeLocation;
        const following = el.childNodes[i + 1]?.sourceCodeLocation;
        if (where.startOffset < previous?.endOffset || where.endOffset > following?.startOffset) continue;
        const raw = html.slice(where.startOffset, where.endOffset);
        // Foster parenting can merge text from opposite sides of a tag.
        if (decode(raw) !== child.value) continue;
        records.push({ root: anchor, path: next, parents, raw, text: child.value,
          start: where.startOffset, end: where.endOffset });
      }
    }
  }
  for (const el of root && "childNodes" in root ? root.childNodes : []) {
    if ("tagName" in el && (el.tagName === "head" || el.tagName === "body")) visit(el, [], el.tagName, "", 0, html.length);
  }
  // parse5 reports UTF-16 offsets. Convert once in source order, even when
  // parser repairs moved a node or introduced an implicit table section.
  let cursor = 0, offset = 0;
  for (const row of records.sort((a, b) => a.start - b.start)) {
    if (row.start < cursor) continue;
    row.lo = offset + bytes(html.slice(cursor, row.start));
    row.hi = row.lo + bytes(row.raw);
    cursor = row.end;
    offset = row.hi;
  }
  return records.filter(r => r.lo != null);
}

function valid(pair) {
  if (!Array.isArray(pair) || pair.length !== 2) return false;
  const [lo, hi] = pair;
  return Number.isSafeInteger(lo) && Number.isSafeInteger(hi) && lo >= 0 && hi > lo;
}

export function mapPage(html, emissions, files, typstTexts) {
  const indices = new Map(files.map((name, i) => [name, i]));
  const retained = new Map();
  const ordered = emissions.filter(e => Array.isArray(e.html) && valid(e.html)).sort((a, b) => a.html[0] - b.html[0]);
  const nodes = [], headings = [], buffer = encoder.encode(html);
  let i = 0;
  for (const { root, path, parents, text, lo, hi } of page(html)) {
    while (i < ordered.length && ordered[i].html[1] <= lo) i++;
    if (i === ordered.length) break;
    if (ordered[i].html[0] >= hi) continue;
    const runs = [];
    let cursor = lo, offset = 0;
    const consume = end => {
      if (end < cursor || end > hi || (buffer[end] & 0xc0) === 0x80) return false;
      const decoded = decode(decoder.decode(buffer.subarray(cursor, end)));
      if (decoded == null || !text.startsWith(decoded, offset)) return false;
      cursor = end;
      offset += decoded.length;
      return true;
    };
    let output = 0, last = 0, ok = true;
    for (let j = i; j < ordered.length && ordered[j].html[0] < hi; j++) {
      const { html: [from, to], text: value, file, range, origin } = ordered[j];
      if (!consume(from)) { ok = false; break; }
      const at = offset;
      if (!consume(to) || text.slice(at, offset) !== value) { ok = false; break; }
      output += bytes(text.slice(last, at));
      const finish = output + bytes(value);
      const run = { output: [output, finish], origin, source: undefined };
      // Org's compiler reports a literal token for both delimiters. Recover
      // its role only from a parsed code parent, then verify it in contract.
      if (origin === "literal" && parents.endsWith("/code") && /\.org$/i.test(file)) run.origin = "inline-code";
      if (indices.has(file) && Array.isArray(range) && valid(range)) run.source = { file: indices.get(file), range };
      if (finish <= output) { ok = false; break; }
      runs.push(run);
      output = finish;
      last = offset;
    }
    if (ok && runs.length && consume(hi) && offset === text.length) {
      nodes.push({ root, path, text, runs });
      if (typstTexts && root === "body" && /\/h[2-6]$/.test(parents)) headings.push({ text, runs });
      runs.forEach((run, k) => retained.set(ordered[i + k], run));
    }
  }
  // A discarded output (e.g. in a template) still claims its input bytes.
  // Scan in source order so even partially overlapping survivors stay locked.
  const claims = emissions.filter(e => indices.has(e.file) && Array.isArray(e.range) && valid(e.range))
    .sort((a, b) => indices.get(a.file) - indices.get(b.file) || a.range[0] - b.range[0]);
  const lost = claims.filter(e => !retained.has(e));
  let j = 0;
  for (const e of claims) {
    const run = retained.get(e);
    if (!run) continue;
    while (j < lost.length && (indices.get(lost[j].file) < indices.get(e.file) ||
      (lost[j].file === e.file && lost[j].range[1] <= e.range[0]))) j++;
    if (lost[j]?.file === e.file && lost[j].range[0] < e.range[1]) run.origin = "unknown";
  }
  const headingSources = new Map();
  for (const { text, runs } of headings) {
    normalizeTypstHeading(text, runs, files, typstTexts, headingSources);
  }
  return nodes;
}

// Typst puts the heading's outer syntax span on a generated counter. Narrow
// that navigation span only when the native emissions establish the exact
// three-part shape: counter, detached space, literal heading body. The
// counter can use any numbering format, so use its emitted byte boundaries.
function normalizeTypstHeading(text, runs, files, texts, sources) {
  const [number, space, body] = runs;
  if (runs.length !== 3 || number.origin !== "transformed" || space.origin !== "detached" ||
      space.source || body.origin !== "literal" || !body.source ||
      number.source?.file !== body.source.file) return;
  const output = encoder.encode(text);
  const counterEnd = number.output[1];
  if (number.output[0] !== 0 || space.output[0] !== counterEnd ||
      space.output[1] !== counterEnd + 1 || output[counterEnd] !== 0x20 ||
      body.output[0] !== space.output[1] || body.output[1] !== output.length) return;
  const [start, end] = number.source.range;
  const [from, to] = body.source.range;
  if (start >= from || end !== to || from - start > 7) return;
  const file = files[body.source.file];
  if (!sources.has(file)) {
    if (typeof texts[file] !== "string") return;
    sources.set(file, encoder.encode(texts[file]));
  }
  const input = sources.get(file);
  if (to > input.length) return;
  const marker = String.fromCharCode(...input.subarray(start, from));
  const title = output.subarray(body.output[0]);
  if (!/^={1,5} +$/.test(marker) || to - from !== title.length ||
      !title.every((byte, i) => input[from + i] === byte)) return;
  number.source.range = [start, start + marker.trimEnd().length];
  number.origin = "generated";
}

// Work inside a single parse5 source location. Track source and rendered
// UTF-8 offsets independently and require exact agreement with the DOM.
function authoredRuns({ raw, text, lo, hi }, file) {
  const whole = origin => [{ output: [0, bytes(text)], source: { file, range: [lo, hi] }, origin }];
  if (raw === text) return whole("literal");
  const runs = [];
  let start = 0, input = lo, output = 0, offset = 0;
  function append(end, value, origin) {
    if (end === start) return true;
    if (!text.startsWith(value, offset)) return false;
    const next = input + bytes(raw.slice(start, end));
    const finish = output + bytes(value);
    runs.push({ output: [output, finish], source: { file, range: [input, next] }, origin });
    start = end;
    input = next;
    output = finish;
    offset += value.length;
    return true;
  }
  let decoded;
  const decoder = new EntityDecoder(htmlDecodeTree, cp => { decoded += String.fromCodePoint(cp); });
  for (let i = 0; i < raw.length; i++) {
    let end;
    if (raw[i] === "\r") {
      end = i + (raw[i + 1] === "\n" ? 2 : 1);
      decoded = "\n";
    } else if (raw[i] === "&") {
      decoded = "";
      decoder.startEntity(DecodingMode.Legacy);
      let length = decoder.write(raw, i + 1);
      if (length < 0) length = decoder.end();
      if (!length) continue;
      end = i + length;
      // Subsequent edits could extend a numeric or legacy named reference.
      // Lock the suffix, retaining all boundaries proven before the '&'.
      if (raw[end - 1] !== ";") {
        decoded = decode(raw.slice(i));
        if (decoded == null) return whole("transformed");
        end = raw.length;
      }
    } else continue;
    if (!append(i, raw.slice(start, i), "literal") || !append(end, decoded, "transformed")) {
      return whole("transformed");
    }
    i = end - 1;
  }
  return append(raw.length, raw.slice(start), "literal") && offset === text.length
    ? runs : whole("transformed");
}

// Resolve display URLs only after binding authored text to the inert source.
export function authored(main, texts) {
  const html = texts[main];
  const file = Object.keys(texts).indexOf(main);
  const nodes = page(html).map(row => ({
    root: row.root, path: row.path, text: row.text, runs: authoredRuns(row, file),
  }));
  return { html, nodes };
}
