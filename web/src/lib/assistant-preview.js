import { capturePreviewTree } from "./render-tree.js";
import { snapshotDigest } from "./projection-digest.js";
import { diagnosticContext } from "./assistant-review.js";
import { formatOf } from "./formats.js";

const owns = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
// Shared with agent-client.js, which validates the same candidate paths
// fetched over authenticated same-origin requests.
export const validPath = (path) => typeof path === "string" && path.length > 0 &&
  !path.startsWith("/") && !path.includes("\\") && !/[\u0000-\u001f]/.test(path) &&
  path.split("/").every((part) => part && part !== "." && part !== "..");

// Turn the immutable manifest fetched by the browser client into the same
// renderer tree used by the live editor. Candidate source is deliberately
// supplied separately from the manifest: a small control frame can identify
// a large file without carrying its contents through the chat relay.
export function candidateTree(candidate) {
  if (!candidate || typeof candidate !== "object") throw new Error("Candidate metadata is required.");
  const manifest = candidate.files;
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("Candidate file manifest is required.");
  }
  const sources = candidate.texts;
  if (!sources || typeof sources !== "object" || Array.isArray(sources)) {
    throw new Error("Candidate source files are required.");
  }
  /** @type {Record<string, {kind: "asset"|"text", sha: string, size: number}>} */
  const files = {};
  /** @type {Record<string, string>} */
  const texts = {};
  /** @type {Record<string, Uint8Array>} */
  const assets = {};
  /** @type {Record<string, string>} */
  const digests = {};
  for (const [path, raw] of Object.entries(manifest)) {
    if (!validPath(path) || !raw || typeof raw !== "object") {
      throw new Error("Candidate manifest contains an invalid file.");
    }
    if (raw.kind !== "asset" && raw.kind !== "text") {
      throw new Error("Candidate manifest contains incomplete file metadata.");
    }
    const kind = raw.kind;
    const sha = raw.sha ? String(raw.sha) : "";
    const size = raw.size;
    if (!sha || !Number.isInteger(size) || size < 0) {
      throw new Error("Candidate manifest contains incomplete file metadata.");
    }
    const entry = { kind, sha, size };
    files[path] = entry;
    if (entry.kind === "text") {
      if (!Object.prototype.hasOwnProperty.call(sources, path) || typeof sources[path] !== "string") {
        throw new Error(`Candidate source for ${path} is unavailable.`);
      }
      texts[path] = sources[path];
    } else {
      digests[path] = entry.sha;
    }
  }
  if (typeof candidate.main !== "string" || !validPath(candidate.main) || !files[candidate.main]) {
    throw new Error("Candidate main file is unavailable.");
  }
  return {
    main: candidate.main,
    files,
    texts,
    digests,
    assets,
    settings: candidate.settings && typeof candidate.settings === "object" ? { ...candidate.settings } : undefined,
  };
}

// The server always sends a candidate reference (`request.candidate`): a
// manifest plus the source files the agent client fetched over authenticated
// same-origin requests, never inline edits carried in the chat frame itself.
/** @param {{request: {candidate?: {main?: string, files?: Record<string, {kind: "asset"|"text", sha: string, size: number}>, texts?: Record<string, string>, settings?: Record<string, unknown>, base_revision?: string, revision?: string, dependency_hash?: string, settings_hash?: string}, base_revision?: string, revision?: string}, gather?: (digests: Record<string, string>) => Promise<import("./render-tree.js").RenderFigures>, tree?: {main?: string, texts?: Record<string, string>, assets?: Record<string, Uint8Array>, urls?: Record<string, string>, digests?: Record<string, string>, files?: Record<string, {sha?: string}>}, render: (tree: object, title: string, options: {exact: true}) => Promise<{html?: string|null, pdf?: Uint8Array|null, diagnostics?: {severity: string, message: string, file?: string, line?: number, column?: number}[], provenance?: {engine?: string}, ok?: boolean, compiledTree?: object}>, title?: (tree: object) => Promise<string>, digest?: (tree: object) => Promise<string>}} options */
export async function previewCandidate({ request, tree: sourceTree, gather, render, title = async (_tree) => "", digest = snapshotDigest }) {
  const referenced = request?.candidate;
  if (!referenced) throw new Error("Candidate reference is required.");
  const tree = capturePreviewTree(candidateTree(referenced));
  const supplied = gather && Object.keys(tree.digests).length
    ? { ...await gather(tree.digests), digests: tree.digests, files: tree.files }
    : sourceTree;
  if (supplied) {
    // Keep only bytes whose path and digest match the candidate manifest.
    for (const [path, sha] of Object.entries(tree.digests)) {
      const suppliedSha = supplied.digests?.[path] || supplied.files?.[path]?.sha;
      if (suppliedSha !== sha || !owns(supplied.assets || {}, path)) continue;
      tree.assets[path] = new Uint8Array(supplied.assets[path]).slice();
      if (supplied.urls?.[path]) tree.urls[path] = supplied.urls[path];
    }
  }
  const baseRevision = request.base_revision || referenced.base_revision;
  const revision = request.revision || referenced.revision;
  if (!baseRevision || !revision) throw new Error("Candidate revisions are required.");
  if (!owns(tree.texts, tree.main)) throw new Error("The main source file is unavailable.");
  if (Object.keys(tree.digests).some((path) => !owns(tree.assets, path))) {
    throw new Error("Document assets are unavailable for verification.");
  }
  // The revision is the projection digest, which names no entry file: the
  // file to render travels beside it, as `main`.
  const candidateRevision = await digest({ ...tree, main: "" });
  if (candidateRevision !== revision) throw new Error("The candidate revision does not match its source files.");
  const rendered = await render(tree, await title(tree), { exact: true });
  // The shared LaTeX queue may have merged this job with a newer one, so the
  // result can describe another tree than the one asked for.
  if (rendered?.compiledTree && rendered.compiledTree !== tree) {
    return {
      revision: candidateRevision,
      base_revision: baseRevision,
      ok: false,
      diagnostics: [{ severity: "error", message: "A newer preview replaced this verification. Try again." }],
      provenance: {
        renderer: "browser",
        engine: formatOf(tree.main) || "markdown",
        implementation: globalThis.__LIBREPAPER_RENDERER_BUILD__ || "web-renderer",
        dependency_hash: referenced.dependency_hash || null,
        settings_hash: referenced.settings_hash || null,
      },
      output: "none",
    };
  }
  const diagnostics = (rendered.diagnostics || []).map((item) => diagnosticContext(item, tree, candidateRevision));
  const hasOutput = typeof rendered.html === "string" || Boolean(rendered.pdf?.byteLength);
  const format = formatOf(tree.main) || "markdown";
  const engine = rendered.provenance?.engine || format;
  return {
    revision: candidateRevision,
    base_revision: baseRevision,
    ok: rendered.ok !== false && hasOutput && !diagnostics.some((item) => !["warning", "info", "hint"].includes(item.severity)),
    diagnostics,
    provenance: {
      ...(rendered.provenance && typeof rendered.provenance === "object" ? rendered.provenance : {}),
      renderer: "browser",
      engine,
      implementation: globalThis.__LIBREPAPER_RENDERER_BUILD__ || "web-renderer",
      dependency_hash: referenced.dependency_hash || null,
      settings_hash: referenced.settings_hash || null,
      environment_reproducible: format !== "quarto",
    },
    output: typeof rendered.html === "string" ? "html" : rendered.pdf?.byteLength ? "pdf" : "none",
  };
}
