// One nested engine, driven.
//
// `worker.js` (the module worker the controller talks to) owns several of
// these -- pdfTeX, or XeTeX plus dvipdfm, or LuaTeX, plus BibTeX/BibTeX8/
// makeindex on demand -- and this file is the class for exactly one of them:
// a message queue with correlation, init, format preload, and the
// write/mkdir/read/run vocabulary every mirror engine controller answers
// to. Nothing from the engine build repository is imported; this was written
// against the controllers' `onmessage` dispatch and reply shapes directly
// (fetched and read from the pinned upstream release while building this).
//
// Two things about those controllers that are easy to get wrong and are the
// reason this file exists rather than one generic postMessage wrapper:
//
//   - Replies carry no request id. Every controller answers each command
//     with a message tagged `cmd`, and a `compilelatex`/`compilebibtex`/
//     `compilepdf`/... request always answers with `cmd: "compile"`
//     regardless of which one was sent. Because this driver only ever has
//     one command of a kind in flight (nothing here races two `run()`s),
//     a per-reply-cmd FIFO queue is enough to correlate correctly -- the
//     same FIFO correlation used by the upstream controllers.
//   - The controllers disagree with each other in small, real ways: BibTeX
//     and makeindex answer `result: "ok"/"error"` (not "failed") and never
//     set a numeric `status`; their `readfile` ignores the requested
//     encoding and always returns a UTF-8 string, unlike the TeX engines'
//     `readfile`, which honours `encoding: "binary"`. `run()` and
//     `readFile()` below normalise across that so callers do not have to
//     know which underlying binary they are talking to.
//
// The nested worker starts from a blob made from verified loader bytes. Its
// imports and locateFile requests are mapped to blobs made from the same
// verified manifest inventory, so a later mirror mutation cannot change the
// executable or Wasm bytes after they have been checked.

import { evictOtherReleases, fetchVerified, readWorkingSet, writeWorkingSet } from "./resources.js";
import { RETAIN_KINDS } from "./staging.js";
import { latexmlControllerExtension } from "./latexml-controller.js";

const GZIP_MAGIC = [0x1f, 0x8b];

async function gunzip(bytes) {
  if (bytes.length < 2 || bytes[0] !== GZIP_MAGIC[0] || bytes[1] !== GZIP_MAGIC[1]) return bytes;
  if (typeof DecompressionStream === "undefined") return bytes;
  const stream = new Response(bytes).body.pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/// The in-worker filename a preloaded format is written under, for the two
/// engines that take theirs by file (XeTeX, LuaTeX) rather than by command
/// (pdfTeX's `loadformat`). Matches the upstream format loader's
/// (`ensureFormat`) contract exactly, because the compiled-in engine core looks for
/// this specific name via kpathsea.
///
/// `xetex: "xetex.fmt"` is not a naming choice here: the compiled
/// `xetex-entry.c` passes `--fmt=xetex` to the engine at start-up
/// (kpathsea format 10), so XeTeX asks for a format under that exact name
/// regardless of what the mirror calls the file it ships (`xetex.fmt.gz`,
/// per the current file-set contract). This one name stays hardcoded here
/// until the engine is rebuilt without that compiled-in string.
const FMT_FILENAME = { xetex: "xetex.fmt", luatex: "luatex.fmt" };

/// The most a working set may hold, as the engine is asked to cap it.
const WORKING_SET_LIMIT = 64 * 1024 * 1024;

/// Kinds whose controller answers `loadbundleindex`/`loadworkingset` (the
/// engine repository's `bundle-mode.js`, imported by every worker).
/// Kept in sync with `worker.js`'s own `BUNDLE_CAPABLE`.
const BUNDLE_CAPABLE = new Set(["pdftex", "xetex", "luatex", "dvipdfm", "bibtex", "bibtex8", "makeindex", "latexml"]);

/** @typedef {{url: string, sha256: string, size: number, gz?: boolean}} EngineFormat */
/** @param {{kind: string, url: string, base?: string, texliveUrl?: string, format?: EngineFormat|null, release?: object|null, assets?: Record<string, object>|null, workerName?: string|null, workingSetKey?: string, workdir?: string, onProgress?: (progress: object) => void, onDownload?: (download: object) => void}} options */
export function createEngine({ kind, url, base, texliveUrl, format, release, assets, workerName, workdir, onProgress, onDownload, workingSetKey }) {
  return new EngineDriver(kind, url, base, texliveUrl, format, release, assets, workerName, workdir, onProgress, onDownload, workingSetKey);
}

class EngineDriver {
  constructor(kind, url, base, texliveUrl, format, release, assets, workerName, workdir, onProgress, onDownload, workingSetKey = kind) {
    this.kind = kind;
    // Local builds share verified release resources but have their own resolver state.
    this.workingSetKey = workingSetKey;
    this.url = url;
    this.base = base || new URL("./", url).href;
    this.texliveUrl = texliveUrl;
    this.format = format ?? null;
    this.release = release ?? null;
    this.assets = assets ?? null;
    this.workerName = workerName ?? null;
    this.workdir = workdir || "";
    this.onProgress = onProgress;
    this.onDownload = onDownload;
    this.worker = null;
    // Reply queues keyed by the reply's own `cmd`. A command with no reply at
    // all (setmainfile, settexliveurl, grace) never enqueues here.
    this.pending = new Map();
    this.madeDirs = new Set();
    // The tree files `worker.js` last wrote into this engine (a Map of path to
    // value), or null when the engine's `/work` is not known to match one.
    // Owned by `staging.js`.
    this.staged = null;
    // Resolver evidence for a package file (kpathsea format 26, `.sty`/
    // `.cls`) the bundle index itself says is not in the mirror -- with an index
    // loaded, "absent" is a lookup, not a 404,
    // so a compile can fail with nothing in the log but a LaTeX
    // "File not found" for a name a reader cannot map to a package by
    // themselves. Collected between `run()` calls (see `run()` below) so the
    // failure this pass actually produced is what gets reported, not a
    // scrap left over from an earlier pass that happened to recover.
    this.mirrorAbsent = [];
    this.blobUrls = [];
    // Milliseconds spent starting this engine, filled in by `init()` and
    // `loadBundleIndex()`.
    this.timings = null;
  }

  /// Every command below waits on this queue, so a caller awaiting `run()`
  /// while `init()` is still in flight simply queues behind it -- there is
  /// no separate "not ready yet" state to check.
  _enqueue(replyCmd) {
    return new Promise((resolve, reject) => {
      const list = this.pending.get(replyCmd) ?? [];
      list.push({ resolve, reject });
      this.pending.set(replyCmd, list);
    });
  }

  _settle(replyCmd, message) {
    const list = this.pending.get(replyCmd);
    if (!list || list.length === 0) return false;
    const waiter = list.shift();
    if (list.length === 0) this.pending.delete(replyCmd);
    waiter.resolve(message);
    return true;
  }

  _rejectAll(error) {
    for (const list of this.pending.values()) {
      for (const waiter of list) waiter.reject(error);
    }
    this.pending.clear();
  }

  /// A command the controller answers: post it, then wait for the next
  /// reply tagged `replyCmd`. `transfer` is for the one caller
  /// (`loadformat`) that hands over an ArrayBuffer it will not reuse.
  async _ask(message, replyCmd, transfer) {
    if (!this.worker) throw new Error(`${this.kind} engine is not initialized`);
    const wait = this._enqueue(replyCmd);
    if (transfer?.length) this.worker.postMessage(message, transfer);
    else this.worker.postMessage(message);
    return wait;
  }

  /// A command none of the controllers answer at all (`setmainfile`,
  /// `settexliveurl`, `grace`). Waiting for a reply that never
  /// arrives would hang every future compile.
  _tell(message, transfer) {
    if (!this.worker) throw new Error(`${this.kind} engine is not initialized`);
    if (transfer?.length) this.worker.postMessage(message, transfer);
    else this.worker.postMessage(message);
  }

  async init() {
    if (this.worker) return;
    const timings = { assetsMs: 0, startMs: 0, formatMs: 0 };
    this.timings = timings;
    // Other releases' caches are dead weight; clearing them is not on the path.
    void evictOtherReleases(this.release);
    let mark = performance.now();
    let host = { source: this.url };
    if (this.assets && this.workerName) {
      const verified = {};
      await Promise.all(Object.entries(this.assets).map(async ([name, file]) => {
        if (!file || !/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isInteger(file.size) || file.size < 0) {
          throw new Error(`Invalid manifest metadata for LaTeX asset ${name}`);
        }
        const response = await fetchVerified(this.release, new URL(file.url, this.base).href, file);
        verified[name] = new Uint8Array(await response.arrayBuffer());
      }));
      const dependencyUrls = {};
      const assetUrls = {};
      for (const [name, bytes] of Object.entries(verified)) {
        const type = /\.js$/i.test(name) ? "text/javascript" : "application/octet-stream";
        const blob = URL.createObjectURL(new Blob([bytes], { type }));
        assetUrls[name] = blob;
        this.blobUrls.push(blob);
        if (/\.js$/i.test(name) && name !== this.workerName) dependencyUrls[name] = blob;
      }
      // The LaTeXML Emscripten stem is `latexml_wasm`, while the published
      // payload is intentionally named `latexml.wasm`.
      if (assetUrls["latexml.wasm"]) assetUrls["latexml_wasm.wasm"] = assetUrls["latexml.wasm"];
      const source = new TextDecoder().decode(verified[this.workerName]);
      // The pinned controllers use WORKROOT for both chdir and file I/O.
      // Set it before startup so every pass sees the same virtual directory.
      let withWorkroot = source;
      if (this.workdir) {
        const root = JSON.stringify(`/work/${this.workdir}`);
        // Kpathsea looks for its executable stubs and configuration by absolute path.
        // Keep those in /work even when the document lives below it.
        const directory = /WORKROOT = ["']\/work["']/;
        if (!directory.test(source) || !source.includes("FS.mkdir(WORKROOT)")) {
          throw new Error("Unsupported TeX working directory");
        }
        withWorkroot = source.replace("FS.mkdir(WORKROOT)", "FS.mkdirTree(WORKROOT)")
          .replace(directory, () => `WORKROOT = ${root}`);
        withWorkroot = withWorkroot.replace(/\$\{WORKROOT\}\/(xetex|luahbtex|xdvipdfmx|texmf\.cnf)`/g, "/work/$1`");
      }
      const withLocateFile = withWorkroot.replace(
        /var Module = self\.Module = \{\}/g,
        "var Module = self.Module = { locateFile: self.__librepaperLocateFile };",
      ).replace(
        /return new URL\(path, self\.location\.href\)\.href;/g,
        "return self.__librepaperLocateFile(path);",
      );
      const extension = this.kind === "latexml" ? latexmlControllerExtension(source) : "";
      this.supportsLatexmlRetain = Boolean(extension);
      const sourceUrl = URL.createObjectURL(new Blob([withLocateFile, extension], { type: "text/javascript" }));
      this.blobUrls.push(sourceUrl);
      host = { source: sourceUrl, imports: dependencyUrls, assets: assetUrls };
    }
    timings.assetsMs = performance.now() - mark;
    mark = performance.now();
    await new Promise((resolve, reject) => {
      // Every engine starts in the same-origin host, which loads the verified
      // script itself; see `engine-host.js` for why the page does not.
      const worker = new Worker(new URL("./engine-host.js", import.meta.url));
      worker.onmessage = (event) => this._onmessage(event.data, resolve, reject);
      worker.onerror = (event) => {
        const error = new Error(`${this.kind} engine worker error: ${event.message || event}`);
        this._rejectAll(error);
        reject(error);
      };
      worker.postMessage({ librepaperEngineHost: host });
      this.worker = worker;
    });
    timings.startMs = performance.now() - mark;
    this._tell({ cmd: "settexliveurl", url: this.texliveUrl });
    mark = performance.now();
    if (this.kind === "pdftex") {
      // Preamble snapshots are an engine-side speed trick (a cached format
      // for the unchanged part of the document); the controller expects a
      // reply, so this is one round trip before the engine is usable.
      await this._ask({ cmd: "setpreamblesnapshot", enabled: false }, "setpreamblesnapshot");
    }
    if (this.format) await this._loadFormat();
    timings.formatMs = performance.now() - mark;
  }

  async _loadFormat() {
    const response = await fetchVerified(this.release, this.format.url, {
      sha256: this.format.sha256,
      size: this.format.size,
    });
    let bytes = new Uint8Array(await response.arrayBuffer());
    if (this.format.gz) bytes = await gunzip(bytes);
    this.onProgress?.({ done: 1, total: 1, scope: "engine and format" });
    if (this.kind === "pdftex") {
      // pdfTeX takes its format by command: the controller keeps it in a JS
      // variable (`self._fmtData`), not on the in-memory filesystem.
      const copy = bytes.slice().buffer;
      await this._ask({ cmd: "loadformat", data: copy }, "loadformat", [copy]);
      return;
    }
    const filename = FMT_FILENAME[this.kind];
    if (!filename) return; // dvipdfm/bibtex/bibtex8/makeindex have no format
    // XeTeX and LuaTeX take theirs by file, written before the first pass --
    // there is no "loadformat" command in either controller. Unlike
    // pdfTeX's `self._fmtData`, this file lives in `/work`, which
    // `flushcache` (the only way to clear a stale snapshot -- see
    // `flushCache` below) wipes entirely; the bytes are kept here so every
    // `flushCache()` can rewrite the file straight back.
    this._fmtFilename = filename;
    this._fmtBytes = bytes;
    await this.writeFile(filename, bytes);
  }

  _onmessage(message, resolveInit, rejectInit) {
    if (!message || typeof message !== "object") return;
    if (!message.cmd) {
      // The one reply every controller sends with no `cmd`: Emscripten's
      // postRun, meaning the engine finished starting.
      if (message.result === "ok") resolveInit();
      else rejectInit(new Error(`${this.kind} engine failed to start`));
      return;
    }
    if (message.cmd === "downloading") {
      // `bundle`/`size` are only present once a release ships a bundle
      // index; legacy per-file mode sends `file` alone, as before.
      this.onDownload?.({ file: message.file, bundle: message.bundle, size: message.size });
      return;
    }
    if (message.cmd === "resolverready") return;
    if (message.cmd === "resolver") {
      // Resolver telemetry from `*-resolver-evidence.js`. Nothing here reads
      // most of it (that file feeds the engine's own diagnostics, which this
      // driver does not reproduce), except the one case a failed compile
      // needs named: a `.sty`/`.cls` (format 26) the bundle index itself
      // says is absent, per docs/specs "Precise failure messages".
      const evidence = message.evidence;
      if (
        evidence &&
        evidence.outcome === "mirror-absent" &&
        evidence.format === 26 &&
        Array.isArray(evidence.attempts) &&
        evidence.attempts.some((attempt) => attempt?.source === "bundle-index")
      ) {
        this.mirrorAbsent.push(evidence.requestedName);
      }
      return;
    }
    if (message.cmd === "workererror") {
      const error = new Error(message.errorMessage || "engine worker error");
      this._rejectAll(error);
      return;
    }
    this._settle(message.cmd, message);
  }

  async mkdir(path) {
    // No controller has `mkdir -p`; each ancestor is created in turn and an
    // "already exists" answer is not a reason to stop, matching the same
    // pattern `swiftlatex.js` uses for the same reason.
    const parts = path.split("/").filter(Boolean);
    let built = "";
    for (const part of parts) {
      built = built ? `${built}/${part}` : part;
      if (this.madeDirs.has(built)) continue;
      this.madeDirs.add(built);
      await this._ask({ cmd: "mkdir", url: built }, "mkdir").catch(() => {});
    }
  }

  /// `bytes` must arrive as bytes, never as a string that happens to look
  /// right: a `Uint8Array` is sent as-is (structured clone preserves it
  /// exactly), and a `string` is sent as-is too, which every controller
  /// writes with `FS.writeFile(path, content)` -- Emscripten's own FS
  /// accepts either and only a `Uint8Array` guarantees encoding-independent
  /// bytes, which matters for a `.bbl`/`.bib`/font file that is not ASCII.
  async writeFile(path, bytesOrString) {
    await this._ask({ cmd: "writefile", url: path, src: bytesOrString }, "writefile");
  }

  /// Asks the controller to keep only `keep` (plus this engine's format file,
  /// when it has one) under `/work`. Resolves to the kept paths the controller
  /// found changed since the host last wrote them, or that are missing; those
  /// are gone from `/work` now and must be written again by the caller.
  async retain(keep) {
    if (this.kind === "latexml" ? !this.supportsLatexmlRetain : !RETAIN_KINDS.has(this.kind)) throw new Error("retain is not supported by " + this.kind);
    const paths = new Set(keep);
    if (this._fmtFilename) paths.add(this._fmtFilename);
    const reply = await this._ask({ cmd: "retain", keep: [...paths] }, "retain");
    // Directories may or may not survive the sweep; a mkdir again is harmless.
    this.madeDirs.clear();
    if (reply.result !== "ok") throw new Error(reply.error || `retain failed on ${this.kind}`);
    const dirty = new Set(reply.dirty || []);
    // The format file is kept, but if the sweep dropped it, put it back as
    // `flushCache` does: the engine cannot compile without it.
    if (this._fmtFilename && this._fmtBytes && dirty.has(this._fmtFilename)) {
      await this.writeFile(this._fmtFilename, this._fmtBytes);
    }
    return dirty;
  }

  /// `binary` defaults true because most callers want bytes; the exception
  /// (an .aux read back to hand to BibTeX, `main.tex` itself) can ask for
  /// `binary: false` and get a string back directly. BibTeX's and
  /// makeindex's controllers ignore the requested encoding and always
  /// decode as UTF-8 -- for those, a `binary: true` request still gets a
  /// string back here and is re-encoded with `TextEncoder`, which is exact
  /// as long as the underlying bytes were valid UTF-8 (true for every
  /// project `.bib`/`.aux` this pipeline writes, since the tree reader
  /// already requires UTF-8 source).
  async readFile(path, binary = true) {
    const reply = await this._ask(
      { cmd: "readfile", url: path, encoding: binary ? "binary" : "utf8" },
      "readfile",
    );
    if (reply.result !== "ok") return null;
    const data = reply.data;
    if (data == null) return null;
    if (!binary) return typeof data === "string" ? data : new TextDecoder().decode(new Uint8Array(data));
    if (typeof data === "string") return new TextEncoder().encode(data);
    return new Uint8Array(data);
  }

  setMainFile(path) {
    this._tell({ cmd: "setmainfile", url: path });
  }

  /// One pass. `cmd` is the controller's own command name
  /// (`compilelatex`/`compilepdf`/`compilebibtex`/`compilebibtex8`/
  /// `compilemakeindex`); `extra` carries the `url` field BibTeX/makeindex
  /// need (the job stem) since they take it on the request rather than via
  /// a prior `setmainfile`.
  async run(cmd, extra = {}) {
    this.mirrorAbsent = [];
    const reply = await this._ask({ cmd, ...extra }, "compile");
    // pdfTeX/XeTeX/dvipdfm/LuaTeX: result "ok"/"failed" plus a numeric exit
    // status (0 and 1 both "compiled", 1 meaning warnings). BibTeX/makeindex:
    // result "ok"/"error", no status at all -- treated as exit 0 or 1.
    // LaTeXML: status 2 means recoverable errors with the document still
    // produced, so any page it wrote is shown alongside its errors.
    const ok = this.kind === "latexml"
      ? typeof reply.status === "number" && reply.status >= 0 && reply.status <= 2 &&
        typeof reply.html === "string" && reply.html.length > 0
      : reply.result === "ok" && (reply.status === undefined || reply.status === 0 || reply.status === 1);
    let bundleStats = null;
    // A trapped engine (negative status) may never answer again.
    if (BUNDLE_CAPABLE.has(this.kind) && !(typeof reply.status === "number" && reply.status < 0)) {
      const set = await this._ask({ cmd: "workingset", limit: WORKING_SET_LIMIT }, "workingset");
      bundleStats = set.stats ?? null;
      if (set.changed) {
        // Saving is best effort and must not delay the result.
        writeWorkingSet(this.release, this.workingSetKey, { resolutions: set.resolutions, files: new Uint8Array(set.files) })
          .catch(() => {});
      }
    }
    return {
      status: typeof reply.status === "number" ? reply.status : ok ? 0 : 1,
      ok,
      pdf: reply.pdf ? new Uint8Array(reply.pdf) : null,
      ...(this.kind === "latexml" ? {
        html: typeof reply.html === "string" ? reply.html : null,
        ...(typeof reply.provenance === "string" ? { provenance: reply.provenance } : {}),
        // Indexed by the source tag in each `data-sourcepos` attribute.
        sources: Array.isArray(reply.sources) ? reply.sources : null,
      } : {}),
      synctex: reply.synctex ? new Uint8Array(reply.synctex) : null,
      log: reply.log || "",
      inputs: Array.isArray(reply.inputFiles) ? reply.inputFiles : null,
      mirrorAbsent: this.mirrorAbsent.slice(),
      phaseTimings: reply.phaseTimings ?? null,
      bundleStats,
    };
  }

  /// Hands the engine the whole-mirror bundle index (unparsed until a lookup
  /// misses), then the working set this release stored for this kind, if any.
  /// Both answer, so a first compile never races either load.
  async loadBundleIndex(bytes) {
    // LuaTeX has no bundle mode; a kind that does not answer is a no-op here
    // so a caller need not special-case it.
    if (!BUNDLE_CAPABLE.has(this.kind)) return null;
    const timings = this.timings ?? (this.timings = {});
    let mark = performance.now();
    const copy = bytes.slice().buffer;
    const reply = await this._ask({ cmd: "loadbundleindex", data: copy }, "loadbundleindex", [copy]);
    timings.indexMs = performance.now() - mark;
    mark = performance.now();
    timings.workingSetFiles = 0;
    const set = await readWorkingSet(this.release, this.workingSetKey);
    if (set) {
      const { buffer, byteOffset, byteLength } = set.files;
      const files = byteOffset === 0 && byteLength === buffer.byteLength ? buffer : buffer.slice(byteOffset, byteOffset + byteLength);
      const loaded = await this._ask(
        { cmd: "loadworkingset", resolutions: set.resolutions, files }, "loadworkingset", [files],
      );
      timings.workingSetFiles = loaded.files ?? 0;
    }
    timings.workingSetMs = performance.now() - mark;
    return reply;
  }

  /// XeTeX only: sends the inflated `icudt68l.dat` bytes (the release ships
  /// them gzipped) so ICU-backed lookups -- font-by-name resolution, Unicode
  /// data the engine core needs -- work in bundle mode, where nothing named
  /// `icudt68l.dat` exists on the endpoint for the worker to fetch by name.
  async loadIcuData(bytes) {
    if (this.kind !== "xetex") return null;
    const copy = bytes.slice().buffer;
    return this._ask({ cmd: "loadicudata", data: copy }, "loadicudata", [copy]);
  }

  /// A fresh `/work` for the next snapshot. BibTeX and makeindex have no
  /// `flushcache` command at all (their controllers never accumulate project
  /// state worth clearing between the one-shot runs they're used for), so
  /// this is a no-op for those two -- `worker.js` always writes their inputs
  /// fresh before every run anyway.
  async flushCache() {
    if (this.kind === "bibtex" || this.kind === "bibtex8" || this.kind === "makeindex") return;
    this._tell({ cmd: "flushcache" });
    this.madeDirs.clear();
    // pdfTeX's format survives `flushcache` (it is a JS variable, never on
    // `/work`); XeTeX's and LuaTeX's do not, since `_loadFormat` wrote
    // theirs as an ordinary file -- rewrite it now so the engine is not left
    // formatless for the compile `stage` is about to run.
    if (this._fmtFilename && this._fmtBytes) {
      await this.writeFile(this._fmtFilename, this._fmtBytes);
    }
  }

  terminate() {
    this.worker?.terminate();
    this.worker = null;
    for (const url of this.blobUrls.splice(0)) URL.revokeObjectURL(url);
    this._rejectAll(new Error(`${this.kind} engine terminated`));
  }
}
