#!/usr/bin/env bun
/*
 * Extracts Quarto and Pandoc names from an installed Quarto resource
 * directory (its `share` folder) into TSV files under names/quarto/.
 *
 *   bun tools/syntax-inventory/extract/quarto.mjs --share DIR
 *
 * Read-only on DIR and dependency-free. Only names, types, engines,
 * formats, defaults and hidden flags are written; option descriptions
 * are never copied. Output is sorted. Backslashes, tabs, carriage returns
 * and newlines inside cells are escaped as \\ \t \r \n.
 *
 * Files written:
 *   cell-options.tsv, document-options.tsv, project-options.tsv,
 *   formats.tsv, crossref-types.tsv, classes.tsv, shortcodes.tsv,
 *   engines-and-languages.tsv, language-keys.tsv, pandoc-extensions.tsv
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// Bun rejects a flow list whose continuation lines are not indented further.
function joinFlowLists(text) {
  return text.replace(/enum: \[[^\]]*\]/g, (list) => list.replace(/\s*\n\s*/g, ' '));
}

const execFileAsync = promisify(execFile);
const OUT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "names", "quarto");

// Schema objects nested deeper than this are not expanded.
const MAX_DEPTH = 5;
const PANDOC_FORMATS = ["markdown", "gfm", "commonmark_x", "org", "latex"];
// Keys that name a schema type; used to read `hidden` on a type body.
const TYPE_KEYS = ["string", "path", "boolean", "number", "object", "arrayOf", "maybeArrayOf", "anyOf", "allOf", "record", "enum"];
// Option groups written under a YAML key in a document's front matter.
const GROUP_PREFIX = { execute: "execute." };
// Options inherit nothing from a root; this is the parent for top-level entries.
const ROOT = { engines: [], formats: [], hidden: false };
const OPTION_HEADER = ["name", "group", "type", "engines", "formats", "default", "hidden"];

// Classes and attributes the Lua filters read that editor/tools/attrs.yml does
// not list. Columns: name, kind, applies to, where found. Source is `curated`.
const CURATED_CLASSES = [
  ["fragment", "class", "img", "filters/main.lua (Figure handler: fragment on Image)"],
  ["lightbox", "class", "img", "filters/main.lua (lightbox class on linked images)"],
  ["lightbox", "attribute", "cell div", "filters/main.lua (div.attributes.lightbox)"],
  ["landscape", "class", "div", "filters/main.lua (docx landscape section)"],
  ["list-table", "class", "div", "filters/main.lua (docx list table)"],
  ["unnumbered", "class", "div,heading", "filters/main.lua (unnumbered class)"],
  ["aside", "class", "div", "filters/main.lua (rewritten to column-margin margin-aside)"],
  ["margin-aside", "class", "div", "filters/main.lua (class added for aside)"],
  ["hidden", "class", "div,span", "filters/main.lua (classes:find hidden)"],
  ["column", "class", "cell", "filters/main.lua (cell.attr.classes:insert column)"],
  ["panel-grid", "class", "div", "filters/main.lua (panel layout)"],
  ["panel-tabset-tabby", "class", "div", "filters/main.lua (tabset style)"],
  ["callout-title", "class", "div", "filters/main.lua (callout title handling)"],
  ["callout-titled", "class", "div", "filters/main.lua (callout title handling)"],
  ["cell", "class", "div", "filters/main.lua (executable cell output wrapper)"],
  ["cell-code", "class", "div", "filters/main.lua (cell code block)"],
  ["cell-output", "class", "div", "filters/main.lua (cell output block)"],
  ["cell-output-display", "class", "div", "filters/main.lua (cell display output)"],
  ["cell-output-stderr", "class", "div", "filters/main.lua (cell stderr output)"],
  ["cell-output-markdown", "class", "div", "filters/main.lua (cell markdown output)"],
  ["cell-annotation", "class", "div", "filters/main.lua (code annotation)"],
  ["code-annotation-code", "class", "div", "filters/main.lua (code annotation)"],
  ["email-text", "class", "div", "filters/main.lua (email format)"],
  ["email-scheduled", "class", "div", "filters/main.lua (email format)"],
  ["output-location", "attribute", "cell", "filters/main.lua (output-location attribute)"],
  ["incremental", "attribute", "document", "filters/modules/constants.lua (writer option read by filters/main.lua)"],
  ["filename", "attribute", "any", "filters/main.lua (attributes filename)"],
  ["cap-location", "attribute", "any", "filters/main.lua (attributes cap-location)"],
  ["alignment", "attribute", "any", "filters/main.lua (attributes alignment)"],
  ["shift", "attribute", "any", "filters/main.lua (attributes shift)"],
  ["dy", "attribute", "any", "filters/main.lua (attributes dy)"],
  ["role", "attribute", "any", "filters/main.lua (attributes role)"],
  ["renderings", "attribute", "cell", "filters/main.lua (attributes renderings)"],
  ["data-value", "attribute", "any", "filters/main.lua (attributes data-value)"],
  ["data-key", "attribute", "any", "filters/main.lua (attributes data-key)"],
  ["ref-parent", "attribute", "any", "filters/main.lua (attributes ref-parent)"],
  ["quarto-postprocess", "attribute", "any", "filters/main.lua (attributes quarto-postprocess)"],
];

// Shortcode arguments for the built-in handlers. Read from the names the
// handlers take; the arguments themselves are curated.
const BUILTIN_SHORTCODE_ARGS = { meta: "key", var: "name", env: "name", brand: "command", contents: "", pagebreak: "" };

// Engines, diagram and code languages handled outside the schema. Curated.
const CURATED_LANGUAGES = [
  ["mermaid", "diagram", "schema/document-mermaid.yml; filters/modules/constants.lua kMermaidClz", "mermaid diagram cells"],
  ["ojs", "code-language", "schema/document-ojs.yml; filters/main.lua (param ojs)", "Observable JS cells"],
  ["dot", "diagram", "curated: filters/main.lua:4776 comment", "uncertain: Graphviz, no dedicated handler found"],
  ["tikz", "diagram", "filters/main.lua:6700 (tikz package injected)", "TeX figures that use tikz"],
];

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const listOf = (v) => {
  if (v === undefined || v === null) return [];
  if (Array.isArray(v)) return v;
  if (isObj(v) && Array.isArray(v.schemas)) return v.schemas;
  return [v];
};
const readYaml = (file) => Bun.YAML.parse(joinFlowLists(readFileSync(file, "utf8"))) ?? [];
const yamlFiles = (dir, prefix) =>
  readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith(".yml"))
    .sort();
const tagList = (v) => (v === undefined || v === null ? undefined : listOf(v).map(String));
const unique = (items) => [...new Set(items)];
const arrayOf = (t) => (/[ |&]/.test(t) ? `(${t})[]` : `${t}[]`);
const fmtDefault = (v) => (v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
const isHidden = (node) =>
  isObj(node) && (node.hidden === true || TYPE_KEYS.some((k) => isObj(node[k]) && node[k].hidden === true));
const fieldsOf = (text) => Object.fromEntries([...text.matchAll(/(\w+)\s*=\s*"([^"]*)"/g)].map((m) => [m[1], m[2]]));

const escapeCell = (v) =>
  String(v).replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\r/g, "\\r").replace(/\n/g, "\\n");

function compareRows(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = String(a[i] ?? "");
    const y = String(b[i] ?? "");
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function writeTsv(file, header, rows) {
  const body = [...rows].sort(compareRows).map((r) => r.map(escapeCell).join("\t"));
  writeFileSync(join(OUT_DIR, file), [header.join("\t"), ...body].join("\n") + "\n");
}

function parseShareArg(argv) {
  const i = argv.indexOf("--share");
  const value = i >= 0 ? argv[i + 1] : argv.find((a) => a.startsWith("--share="))?.slice("--share=".length);
  if (!value) throw new Error("usage: bun quarto.mjs --share DIR");
  return resolve(value);
}

function loadDefinitions(schemaDir) {
  return new Map(
    readYaml(join(schemaDir, "definitions.yml"))
      .filter((e) => isObj(e) && typeof e.id === "string")
      .map(({ id, ...body }) => [id, body]),
  );
}

// ---------------------------------------------------------------------------
// Schema walking. A node is a schema in the Quarto YAML DSL; inspect() returns
// a short type string plus the object properties it declares.

function mergeProps(target, source) {
  for (const [k, v] of source) if (!target.has(k)) target.set(k, v);
}

function inspectRef(id, ctx) {
  if (ctx.stack.includes(id) || ctx.stack.length >= MAX_DEPTH || !ctx.defs.has(id)) {
    return { type: `ref(${id})`, props: new Map() };
  }
  ctx.stack.push(id);
  try {
    return inspect(ctx.defs.get(id), ctx);
  } finally {
    ctx.stack.pop();
  }
}

function inspect(node, ctx) {
  if (typeof node === "string") return { type: node, props: new Map() };
  if (!isObj(node)) return { type: "any", props: new Map() };
  if ("schema" in node) return inspect(node.schema, ctx);
  if ("ref" in node) return inspectRef(node.ref, ctx);
  if ("resolveRef" in node) return inspectRef(node.resolveRef, ctx);
  if ("enum" in node) {
    const values = Array.isArray(node.enum) ? node.enum : listOf(isObj(node.enum) ? node.enum.values : undefined);
    return { type: `enum(${values.map(String).join(",")})`, props: new Map() };
  }
  for (const key of ["anyOf", "allOf"]) {
    if (!(key in node)) continue;
    const parts = [];
    const props = new Map();
    for (const branch of listOf(node[key])) {
      const r = inspect(branch, ctx);
      parts.push(r.type);
      mergeProps(props, r.props);
    }
    const sep = key === "anyOf" ? " | " : " & ";
    return { type: unique(parts).join(sep) || "any", props };
  }
  if ("maybeArrayOf" in node) {
    const r = inspect(node.maybeArrayOf, ctx);
    return { type: `${r.type} | ${arrayOf(r.type)}`, props: r.props };
  }
  if ("arrayOf" in node) {
    const inner = isObj(node.arrayOf) && "schema" in node.arrayOf ? node.arrayOf.schema : node.arrayOf;
    const r = inspect(inner, ctx);
    return { type: arrayOf(r.type), props: r.props };
  }
  if ("record" in node) {
    const rec = isObj(node.record) ? node.record : {};
    const fields = isObj(rec.properties) ? rec.properties : rec;
    const props = new Map(Object.entries(fields).filter(([k]) => k !== "additionalProperties"));
    return { type: "object", props };
  }
  if ("object" in node) {
    const obj = isObj(node.object) ? node.object : {};
    const props = new Map();
    // Base-class properties first, then this object's own properties override them.
    for (const sup of listOf(obj.super)) for (const [k, v] of inspect(sup, ctx).props) props.set(k, v);
    for (const [k, v] of Object.entries(isObj(obj.properties) ? obj.properties : {})) props.set(k, v);
    const extra = isObj(obj.additionalProperties) ? inspect(obj.additionalProperties, ctx).type : null;
    return { type: props.size === 0 && extra ? `map(${extra})` : "object", props };
  }
  for (const key of ["string", "path", "boolean", "number"]) {
    if (key in node) return { type: key, props: new Map() };
  }
  if ("null" in node) return { type: "null", props: new Map() };
  return { type: "any", props: new Map() };
}

// Emits one option row, then one row per nested property (dotted name).
// `raw` is either a bare schema or a wrapper `{ schema, default, hidden, tags }`.
function emitOption(rows, ctx, name, group, raw, parent, depth) {
  const schemaNode = isObj(raw) && "schema" in raw ? raw.schema : raw;
  const meta = isObj(raw) ? raw : {};
  const info = inspect(schemaNode, ctx);
  const tags = isObj(meta.tags) ? meta.tags : {};
  const row = {
    name,
    group,
    type: info.type,
    engines: tagList(tags.engine) ?? parent.engines,
    formats: tagList(tags.formats) ?? parent.formats,
    default: fmtDefault(meta.default),
    hidden: meta.hidden === true || isHidden(schemaNode) || parent.hidden,
  };
  rows.push(row);
  if (depth < MAX_DEPTH) {
    for (const [key, child] of info.props) emitOption(rows, ctx, `${name}.${key}`, group, child, row, depth + 1);
  }
  return row;
}

function optionRows(dir, files, groupOf, defs) {
  const rows = [];
  for (const file of files) {
    const group = groupOf(file);
    const prefix = GROUP_PREFIX[group] ?? "";
    for (const entry of readYaml(join(dir, file))) {
      if (!isObj(entry) || typeof entry.name !== "string") continue;
      const ctx = { defs, stack: [] };
      const row = emitOption(rows, ctx, prefix + entry.name, group, entry, ROOT, 0);
      if (typeof entry.alias === "string") rows.push({ ...row, name: prefix + entry.alias });
    }
  }
  return rows.map((r) => [
    r.name,
    r.group,
    r.type,
    r.engines.join(","),
    r.formats.join(","),
    r.default,
    r.hidden ? "true" : "false",
  ]);
}

// ---------------------------------------------------------------------------

function extensionManifests(share) {
  const root = join(share, "extensions", "quarto");
  return readdirSync(root)
    .sort()
    .flatMap((dir) => {
      const path = join(root, dir, "_extension.yml");
      return existsSync(path) ? [{ dir, path, manifest: readYaml(path) }] : [];
    });
}

function schemaTagFormats(schemaDir) {
  const found = new Map();
  const files = ["project.yml", ...yamlFiles(schemaDir, "cell-"), ...yamlFiles(schemaDir, "document-")];
  for (const file of files) {
    for (const entry of readYaml(join(schemaDir, file))) {
      const formats = tagList(isObj(entry?.tags) ? entry.tags.formats : undefined) ?? [];
      for (const f of formats) {
        if (!f.startsWith("$") && !found.has(f)) found.set(f, `schema/${file}`);
      }
    }
  }
  return found;
}

function formatRows(share, schemaTags) {
  const rows = [];
  const aliasFile = readYaml(join(share, "schema", "format-aliases.yml"));
  const aliases = isObj(aliasFile) && isObj(aliasFile.aliases) ? aliasFile.aliases : {};
  for (const [name, members] of Object.entries(aliases)) {
    const list = listOf(members).map(String);
    rows.push([name, "alias", list.join(","), "schema/format-aliases.yml"]);
    if (name === "pandoc-all") {
      for (const m of list) {
        rows.push([m, m === "dashboard" ? "quarto" : "pandoc", "", "schema/format-aliases.yml pandoc-all"]);
      }
    }
  }
  for (const dir of readdirSync(join(share, "formats")).sort()) {
    rows.push([dir, "quarto-resources", "", "formats/"]);
  }
  for (const ext of extensionManifests(share)) {
    const declared = ext.manifest?.contributes?.formats;
    const names = isObj(declared)
      ? Object.keys(declared)
      : listOf(declared).map((x) => (isObj(x) ? Object.keys(x)[0] : String(x)));
    for (const n of names) {
      if (n) rows.push([n, "extension", "", `extensions/quarto/${ext.dir}/_extension.yml`]);
    }
  }
  for (const [name, source] of schemaTags) {
    if (!rows.some((r) => r[0] === name)) rows.push([name, "schema-tag", "", source]);
  }
  return rows;
}

function langKeyFor(prefix, label, lang) {
  const l = label.toLowerCase();
  const candidates = [
    `crossref-${prefix}-title`,
    `crossref-${prefix}-prefix`,
    `callout-${l}-title`,
    `environment-${l}-title`,
  ];
  return candidates.find((k) => Object.hasOwn(lang, k)) ?? "";
}

function crossrefRows(share, lang) {
  const file = "filters/crossref/crossref.lua";
  const text = readFileSync(join(share, file), "utf8");
  const found = [];
  // Category tables: each entry is a flat table with a ref_type field.
  for (const m of text.matchAll(/\{([^{}]*)\}/g)) {
    const f = fieldsOf(m[1]);
    if (f.ref_type) {
      found.push({ prefix: f.ref_type, kind: (f.kind ?? "").toLowerCase(), label: f.name ?? f.prefix ?? "", source: `${file} categories` });
    }
  }
  // Theorem-like environments.
  const open = "theorem_types = {";
  const headerAt = text.indexOf(open);
  const bodyEnd = headerAt < 0 ? -1 : text.indexOf("\n}", headerAt);
  if (headerAt < 0 || bodyEnd < 0) throw new Error(`theorem_types table not found in ${file}`);
  const body = text.slice(headerAt + open.length, bodyEnd);
  for (const m of body.matchAll(/^\s*(\w+) = \{([^{}]*)\}/gm)) {
    found.push({ prefix: m[1], kind: "theorem", label: fieldsOf(m[2]).title ?? "", source: `${file} theorem_types` });
  }
  // Equation, section, chapter and appendix refs. The Lua source only notes them
  // as future kinds and handles them in main.lua, so this list is curated.
  const curated = [
    ["eq", "inline", "crossref-eq-prefix"],
    ["sec", "anchor", "crossref-sec-prefix"],
    ["ch", "anchor", "crossref-ch-prefix"],
    ["apx", "anchor", "crossref-apx-prefix"],
  ];
  for (const [prefix, kind, key] of curated) {
    found.push({ prefix, kind, label: lang[key] ?? "", source: `curated (${file} comments)` });
  }
  return found.map((p) => [p.prefix, p.kind, p.label, langKeyFor(p.prefix, p.label, lang), p.source]);
}

function classRows(share) {
  const found = new Map();
  const put = (name, kind, applies, source, where) => {
    const key = `${kind}\u0000${name}`;
    const row = found.get(key) ?? { name, kind, applies: new Set(), source, where: new Set() };
    row.applies.add(applies);
    row.where.add(where);
    found.set(key, row);
  };
  for (const g of readYaml(join(share, "editor", "tools", "attrs.yml"))) {
    if (!isObj(g) || !Array.isArray(g.completions)) continue;
    const applies = Array.isArray(g.contexts) && g.contexts.length ? g.contexts.join(",") : "any";
    const where = `editor/tools/attrs.yml group ${g.group}`;
    for (const c of g.completions) {
      for (const token of String(c.value ?? "").split(/\s+/)) {
        const cls = /^\.([A-Za-z][\w-]*)/.exec(token);
        if (cls) {
          put(cls[1], "class", applies, "attrs.yml", where);
          continue;
        }
        const attr = /^([A-Za-z][\w-]*)=/.exec(token);
        if (attr) put(attr[1], "attribute", applies, "attrs.yml", where);
      }
    }
  }
  for (const [name, kind, applies, where] of CURATED_CLASSES) {
    if (!found.has(`${kind}\u0000${name}`)) put(name, kind, applies, "curated", where);
  }
  return [...found.values()].map((r) => [r.name, r.kind, [...r.applies].join(","), r.source, [...r.where].join("; ")]);
}

function shortcodeRows(share) {
  const rows = [];
  const main = readFileSync(join(share, "filters", "main.lua"), "utf8");
  for (const m of main.matchAll(/handlers\['([\w-]+)'\] = \{ handle/g)) {
    rows.push([m[1], "builtin", BUILTIN_SHORTCODE_ARGS[m[1]] ?? "", "filters/main.lua handlers; arguments curated"]);
  }
  for (const ext of extensionManifests(share)) {
    for (const file of listOf(ext.manifest?.contributes?.shortcodes).map(String)) {
      const path = join(dirname(ext.path), file);
      if (!existsSync(path)) continue;
      const text = readFileSync(path, "utf8");
      const positional = unique([...text.matchAll(/args\[(\d+)\]/g)].map((m) => `arg${m[1]}`)).sort();
      const keyword = unique([...text.matchAll(/kwargs\[\s*["']([\w-]+)["']\s*\]/g)].map((m) => m[1])).sort();
      const names = unique([...text.matchAll(/\[\s*["']([\w-]+)["']\s*\]\s*=\s*function/g)].map((m) => m[1])).sort();
      for (const name of names) {
        rows.push([
          name,
          `extension ${ext.dir}`,
          [...positional, ...keyword].join(","),
          `extensions/quarto/${ext.dir}/${file}; arguments inferred from source`,
        ]);
      }
    }
  }
  return rows;
}

function engineRows(share) {
  const rows = [];
  const schemaDir = join(share, "schema");
  for (const file of [...yamlFiles(schemaDir, "cell-"), ...yamlFiles(schemaDir, "document-")]) {
    const source = `schema/${file}`;
    for (const entry of readYaml(join(schemaDir, file))) {
      if (!isObj(entry)) continue;
      for (const e of tagList(isObj(entry.tags) ? entry.tags.engine : undefined) ?? []) {
        rows.push([e, "engine", source, `tag on ${entry.name}`]);
      }
      if (entry.name === "engine") {
        const completions = entry.schema?.string?.completions ?? entry.schema?.completions ?? [];
        for (const e of completions) rows.push([String(e), "engine", source, "completion of engine option"]);
      }
    }
  }
  for (const [name, kind, source, note] of CURATED_LANGUAGES) rows.push([name, kind, source, note]);
  const constants = readFileSync(join(share, "filters", "modules", "constants.lua"), "utf8");
  const start = constants.indexOf("kLangCommentChars = {");
  const end = start < 0 ? -1 : constants.indexOf("\n}", start);
  if (start < 0 || end < 0) throw new Error("kLangCommentChars not found in constants.lua");
  for (const m of constants.slice(start, end).matchAll(/^\s+([\w+-]+) = \{([^{}]*)\}/gm)) {
    const comment = m[2].replace(/"/g, "").replace(/\s+/g, " ").trim();
    rows.push([m[1], "comment-syntax", "filters/modules/constants.lua kLangCommentChars", `comment: ${comment}`]);
  }
  return rows;
}

async function pandocRows(share) {
  const bundled = join(dirname(share), "bin", "quarto");
  const quarto = existsSync(bundled) ? bundled : "quarto";
  const states = new Map();
  for (const fmt of PANDOC_FORMATS) {
    const { stdout } = await execFileAsync(quarto, ["pandoc", `--list-extensions=${fmt}`], { maxBuffer: 1 << 24 });
    for (const line of stdout.split("\n")) {
      const m = /^([+-])(\S+)\s*$/.exec(line);
      if (!m) continue;
      if (!states.has(m[2])) states.set(m[2], {});
      states.get(m[2])[fmt] = m[1] === "+" ? "enabled" : "disabled";
    }
  }
  return [...states.keys()].sort().map((ext) => [ext, ...PANDOC_FORMATS.map((f) => states.get(ext)[f] ?? "absent")]);
}

async function main() {
  const share = parseShareArg(process.argv.slice(2));
  const schemaDir = join(share, "schema");
  if (!existsSync(join(schemaDir, "definitions.yml"))) throw new Error(`no Quarto schema under ${share}`);
  mkdirSync(OUT_DIR, { recursive: true });

  const defs = loadDefinitions(schemaDir);
  const lang = readYaml(join(share, "language", "_language.yml"));
  const cellFiles = yamlFiles(schemaDir, "cell-");
  const documentFiles = yamlFiles(schemaDir, "document-");

  writeTsv(
    "cell-options.tsv",
    OPTION_HEADER,
    optionRows(schemaDir, cellFiles, (f) => f.slice("cell-".length, -".yml".length), defs),
  );
  writeTsv(
    "document-options.tsv",
    OPTION_HEADER,
    optionRows(schemaDir, documentFiles, (f) => f.slice("document-".length, -".yml".length), defs),
  );
  writeTsv("project-options.tsv", OPTION_HEADER, optionRows(schemaDir, ["project.yml"], () => "project", defs));
  writeTsv("formats.tsv", ["name", "kind", "expands_to", "source"], formatRows(share, schemaTagFormats(schemaDir)));
  writeTsv(
    "crossref-types.tsv",
    ["prefix", "kind", "default_label", "language_key", "source"],
    crossrefRows(share, lang),
  );
  writeTsv("classes.tsv", ["name", "kind", "applies_to", "source", "where_found"], classRows(share));
  writeTsv("shortcodes.tsv", ["name", "kind", "arguments", "source"], shortcodeRows(share));
  writeTsv("engines-and-languages.tsv", ["name", "kind", "source", "note"], engineRows(share));
  writeTsv(
    "language-keys.tsv",
    ["key", "english"],
    Object.keys(lang).map((k) => [k, lang[k]]),
  );
  writeTsv("pandoc-extensions.tsv", ["extension", ...PANDOC_FORMATS], await pandocRows(share));
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
