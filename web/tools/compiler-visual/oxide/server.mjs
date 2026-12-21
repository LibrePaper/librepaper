// This process compiles only a trusted operator-selected fixture and bounded
// replacements inside explicitly named prose. Never point it at untrusted TeX.
import { dirname, resolve } from "node:path";
import { convert, latexNodes, verifiedBinary } from "./native.mjs";
import { allowedProse, prose } from "../../../src/lib/compiler-visual/oxide-policy.js";

const origin = process.env.LP_OXIDE_ORIGIN;
if (!origin || !/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(origin))
  throw Error("Set LP_OXIDE_ORIGIN to the exact loopback reader origin");
const manifest = process.argv[2];
if (!manifest) throw Error("Usage: bun server.mjs demo.json");
const { main, files, editable = [] } = await Bun.file(manifest).json();
const original = Object.fromEntries(await Promise.all(files.map(async file =>
  [file, await Bun.file(resolve(dirname(manifest), file)).text()])));
const binary = await verifiedBinary();

async function compile(texts) {
  let directory;
  const { html, rows } = await convert(binary, main, texts, dir => { directory = dir; });
  return { html, files, nodes: latexNodes(rows, files, texts, directory) };
}

const baseline = await compile(original);
const slots = new Map();
for (const { file, line, prose: phrase } of editable) {
  const lines = original[file].split("\n");
  const source = lines[line - 1];
  const start = source.indexOf(phrase);
  const key = file + ":" + line;
  if (!prose.test(phrase) || start < 0 || source.lastIndexOf(phrase) !== start || slots.has(key))
    throw Error("Expected one unique prose slot per line at " + key);
  const prefix = source.slice(0, start), suffix = source.slice(start + phrase.length);
  if (/[A-Za-z\\]$/.test(prefix)) throw Error("Unsafe slot boundary at " + key);
  // Only a unique byte-for-byte literal or direct argument can authorize
  // a change. Generated text and repeated source claims remain immutable.
  const offset = Buffer.byteLength([...lines.slice(0, line - 1), prefix].join("\n"));
  const claims = new Uint16Array(phrase.length), exact = new Uint8Array(phrase.length);
  for (const node of baseline.nodes) for (const run of node.runs) {
    if (run.source?.file !== files.indexOf(file)) continue;
    const [from, to] = run.source.range;
    if (from >= offset + phrase.length || to <= offset) continue;
    const [a, b] = run.output;
    const literal = run.origin === "literal" && !run.invocation;
    const argument = run.origin === "argument" && (!run.invocation ||
      (run.invocation.file === run.source.file && run.invocation.range[1] <= from));
    const verified = node.root === "body" && (literal || argument) &&
      Buffer.from(node.text).subarray(a, b).equals(Buffer.from(original[file]).subarray(from, to));
    for (let i = Math.max(0, from - offset); i < Math.min(phrase.length, to - offset); i++) {
      claims[i]++;
      if (verified) exact[i] = 1;
    }
  }
  slots.set(key, { prefix, suffix, phrase, allowed: Array.from(claims, (n, i) => n === 1 && exact[i] === 1) });
}

function ranges({ main: entry, active = entry, texts }) {
  if (entry !== main || !files.includes(active) || !texts || Object.keys(texts).length !== files.length) return null;
  const result = [];
  for (const file of files) {
    if (!Object.hasOwn(texts, file) || typeof texts[file] !== "string") return null;
    const next = texts[file].split("\n"), lines = original[file].split("\n");
    if (next.length !== lines.length) return null;
    let offset = 0;
    for (const [i, line] of next.entries()) {
      const slot = slots.get(file + ":" + (i + 1));
      if (slot) {
        const { prefix, suffix, phrase, allowed } = slot;
        const value = line.slice(prefix.length, line.length - suffix.length);
        if (line !== prefix + value + suffix || !allowedProse(slot, value)) return null;
        const from = offset + prefix.length;
        result.push({ file, from, to: from + value.length, phrase, allowed });
      } else if (line !== lines[i]) return null;
      offset += line.length + 1;
    }
  }
  return result;
}

const headers = { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "POST",
  "Access-Control-Allow-Headers": "Content-Type", "Cache-Control": "no-store" };
const server = Bun.serve({
  hostname: "127.0.0.1", port: Number(process.env.PORT || 4195), maxRequestBodySize: 1024 * 1024,
  async fetch(req, host) {
    if (req.headers.get("Host") !== host.url.host || req.headers.get("Origin") !== origin ||
        new URL(req.url).pathname !== "/compile") return new Response(null, { status: 403 });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (req.method !== "POST" || req.headers.get("Content-Type") !== "application/json")
      return new Response(null, { status: 415, headers });
    const body = await req.json().catch(() => null);
    const oxideRanges = body && ranges(body);
    if (!oxideRanges) return new Response(null, { status: 403, headers });
    try {
      const page = files.every(file => body.texts[file] === original[file]) ? baseline : await compile(body.texts);
      return Response.json({ ...page, oxideRanges }, { headers });
    } catch { return new Response(null, { status: 422, headers }); }
  },
});
console.log(server.url.href);
