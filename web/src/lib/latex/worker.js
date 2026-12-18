// The compile, off the main thread.
//
// This is the module worker `latex/route.js` and the controller
// (`web/src/lib/latex.js`, package B2) talk to. It owns one release at a
// time and lazily creates the nested engine workers it needs
// (`driver.js`, one per pdfTeX/XeTeX/dvipdfm/LuaTeX/BibTeX/BibTeX8/
// makeindex), replacing the old two-message SwiftLaTeX protocol with the one
// shown below:
//
//   in  { id, cmd: "configure", base, release }
//   in  { id, cmd: "stage", engine, tree, generated }
//   in  { id, cmd: "tex", engine, main }
//   in  { id, cmd: "bibtex", stem, eight }
//   in  { id, cmd: "makeindex", stem }
//   in  { id, cmd: "write", path, bytes }
//   in  { id, cmd: "read", path }
//   in  { id, cmd: "retire" }
//   out { id, ok: true, ... } | { id, failed: "message" }
//   out { cmd: "progress", done, total, scope }   -- unsolicited
//   out { cmd: "downloading", file }              -- unsolicited
//
// Every command carries an id and every reply echoes it, unlike the old
// protocol (`ready`/`compiled`/`failed` with no correlation at all), because
// this worker now fields several kinds of request -- a `bibtex` call can be
// in flight while a `read` for an unrelated file arrives -- and there is no
// longer exactly one request in the air at a time.
//
// The GLUE map from the old protocol is gone: there is exactly one adapter
// now (`driver.js`), selected by engine kind, not by distribution name.

import { createEngine } from "./driver.js";
import { ensureDirs, stageEngine, writeFiles } from "./staging.js";
import { fetchVerified } from "./resources.js";
import { sha256Hex } from "../digest.js";
import { packageNames, nearestPackage } from "./near-miss.js";
import { relativePath, dirname, resolvePath } from "../completion/paths.js";

/// Which underlying engine kinds a project engine name needs, in the order
/// their controllers should be driven: the first is the one that runs LaTeX
/// itself, the rest (dvipdfm, for XeTeX) receive the whole project tree too
/// -- dvipdfmx resolves images and embedded fonts against project-relative
/// paths on its own, exactly as `xetex-engine.js`'s own `writeFile` override
/// mirrors every project write to both engines.
const KINDS = {
  pdflatex: ["pdftex"],
  xelatex: ["xetex", "dvipdfm"],
  lualatex: ["luatex"],
  latexml: ["latexml"],
};

/// Engine kinds whose worker answers `loadbundleindex` (see the engine
/// repository's `bundle-mode.js`) -- every engine the mirror ships. A release
/// without LuaTeX has no `engines.luatex`; `startEngine` fails that case.
const BUNDLE_CAPABLE = new Set(["pdftex", "xetex", "luatex", "dvipdfm", "bibtex", "bibtex8", "makeindex", "latexml"]);

// Released dvipdfm workers import the XeTeX resolver telemetry shim, but the
// pinned format-2 manifest still omits it from dvipdfm's inventory. Keep this
// hash-verified fallback until the manifest lists it for dvipdfm or no
// supported worker imports it.
const COMPATIBILITY_ASSETS = { dvipdfm: ["xetex-resolver-evidence.js"] };

const GZIP_MAGIC = [0x1f, 0x8b];

async function ensureGzip(bytes) {
  if (!bytes || !bytes.length) return null;
  if (bytes[0] === GZIP_MAGIC[0] && bytes[1] === GZIP_MAGIC[1]) return bytes; // already gzip
  if (typeof CompressionStream === "undefined") return bytes; // best effort
  const stream = new Response(bytes).body.pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/// TeX names its outputs after the job name, not the path it was given: a
/// compile of `paper/main.tex` writes `main.pdf`, not `paper/main.pdf`.
function stemOf(path) {
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base.replace(/\.[^.]+$/, "");
}

/// Helper engines a project engine may call on after the pass, which a stage
/// for a different project engine must not retire.
const HELPER_KINDS = new Set(["bibtex", "bibtex8", "makeindex"]);

const OUTPUT_EXTENSIONS = ["aux", "bcf", "idx", "ind", "ilg", "bbl", "blg", "toc", "lof", "lot", "out", "run.xml"];

class Worker2 {
  constructor() {
    this.base = null;
    this.release = null;
    this.engines = new Map(); // kind -> ready engine driver
    this.starting = new Map(); // kind -> Promise of the driver being started
    // Kinds whose startup timings an earlier `tex` reply already carried.
    this.reported = new Set();
    // The release's `bundles.json`, fetched once
    // in `configure` below. Bundle mode is the only mode a worker speaks any
    // more -- there is no per-file TeX Live snapshot mirror left to fall
    // back to -- so this is always populated once `configure` succeeds.
    this.bundleIndexBytes = null;
    // Package basenames read from that index, for near-miss suggestions.
    // Filled on first use after each `configure`.
    this.packageNames = null;
    // The most recently staged snapshot: bibtex/makeindex need the project's
    // .bib/.bst/.idx-adjacent files and the engine name to know which
    // primary engine holds the .aux they run against, and neither travels on
    // the bibtex/makeindex command itself (section 2.4).
    this.tree = null;
    this.engineName = null;
    this.workdir = "";
  }

  async handle(message) {
    const { id, cmd } = message;
    switch (cmd) {
      case "configure":
        return { id, ...(await this.configure(message)) };
      case "stage":
        return { id, ...(await this.stage(message)) };
      case "tex":
        return { id, ...(await this.tex(message)) };
      case "bibtex":
        return { id, ...(await this.bibtex(message)) };
      case "makeindex":
        return { id, ...(await this.makeindex(message)) };
      case "write":
        return { id, ...(await this.write(message)) };
      case "read":
        return { id, ...(await this.read(message)) };
      case "retire":
        return { id, ...(await this.retire()) };
      default:
        throw new Error(`unknown command ${cmd}`);
    }
  }

  // -- configure --------------------------------------------------------

  async configure({ base, release }) {
    if (this.release && this.release.id !== release?.id) {
      // A different release: nothing initialized against the old one is
      // safe to keep (different engine builds, different TeX Live).
      await this.retire();
    }
    this.base = base;
    this.release = release;
    // Older controllers ignore `retain` and never answer it, so it is only
    // sent when the release says its controllers support it.
    this.canRetain = Array.isArray(release?.capabilities) && release.capabilities.includes("retain");
    this.bundleIndexBytes = null;
    this.packageNames = null;

    // This worker speaks exactly one release format (2: paths relative to the
    // release directory `base`, bundled releases). Anything else is a release
    // this build cannot compile against at all, not a degraded mode.
    if (release?.format !== 2) {
      throw new Error(`this LaTeX release is format ${release?.format ?? "unknown"}, but this build only speaks format 2`);
    }

    // Every release fetches its `bundles.json`
    // once here, then verified against the digest the release entry pins -- the
    // same trust boundary `fetchVerified` gives every digested file, just
    // without Cache Storage, since this file is small. Everything under a
    // release directory is immutable, so no revalidation is needed. A release with no
    // `bundles` at all predates this mirror shape entirely and is refused
    // rather than served through a per-file TeX Live path that no longer
    // exists in this worker.
    if (!release?.bundles) {
      throw new Error("this mirror predates bundled releases");
    }
    const bundleInfo = Object.values(release.files || {}).find((file) => file?.url === release.bundles.index);
    if (!bundleInfo || !/^[a-f0-9]{64}$/.test(bundleInfo.sha256) || !Number.isInteger(bundleInfo.size) || bundleInfo.size < 0) {
      throw new Error("Missing or invalid manifest metadata for bundles.json");
    }
    const url = resolve(this.base, release.bundles.index);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`bundles.json fetch failed: ${url}: ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== bundleInfo.size) {
      throw new Error(`bundles.json size mismatch (expected ${bundleInfo.size}, got ${bytes.length})`);
    }
    if ((await sha256Hex(bytes)) !== bundleInfo.sha256 || bundleInfo.sha256 !== release.bundles.sha256) {
      throw new Error("bundles.json digest mismatch");
    }
    this.bundleIndexBytes = bytes;
    return { ok: true, engines: Object.keys(this.release?.engines ?? {}) };
  }

  emit(cmd, extra) {
    self.postMessage({ cmd, ...extra });
  }

  // -- engine lifecycle ---------------------------------------------------

  /// The ready engine for `kind`, starting it if need be. Concurrent callers
  /// (a stage and a bibtex prewarm, say) share one start.
  async ensureEngine(kind) {
    const existing = this.engines.get(kind);
    if (existing) return existing;
    let starting = this.starting.get(kind);
    if (!starting) {
      starting = this.startEngine(kind).then(
        (engine) => {
          this.starting.delete(kind);
          this.engines.set(kind, engine);
          return engine;
        },
        (error) => {
          this.starting.delete(kind);
          throw error;
        },
      );
      this.starting.set(kind, starting);
    }
    return starting;
  }

  async startEngine(kind) {
    // Bundle mode is the only mode this worker speaks now (see `configure`),
    // and every shipped engine resolves through it. A kind outside the set
    // has no per-file path to fall back to, so it fails cleanly here.
    if (!BUNDLE_CAPABLE.has(kind)) {
      throw new Error(`${kind} is not available in this release`);
    }
    const spec = this.release?.engines?.[kind];
    if (!spec) throw new Error(`release ${this.release?.id} has no ${kind} engine`);
    const workerUrl = resolve(this.base, spec.worker);
    const names = [...new Set([...(spec.files || [spec.worker]), ...(COMPATIBILITY_ASSETS[kind] || [])])];
    if (!names.includes(spec.worker)) throw new Error(`Incomplete ${kind} asset inventory: ${spec.worker}`);
    const assets = {};
    for (const name of names) {
      const info = this.release.files?.[name];
      if (!info || !/^[a-f0-9]{64}$/.test(info.sha256) || !Number.isInteger(info.size) || info.size < 0) {
        throw new Error(`Missing or invalid manifest metadata for ${kind} asset ${name}`);
      }
      assets[name] = info;
    }
    // A release with `bundles` has no separate TeX Live snapshot mirror to
    // point the resolver at, because the bundle tree is now part of the release
    // payload -- `settexliveurl` gets the
    // directory `bundles.json` itself lives in instead, since bundle URLs
    // in the index are relative paths ("b/<sha256>/<slug>.tar") written by
    // `tools/build-bundles.mjs` alongside it, matching the mirror layout
    // wasm-latex's build tool writes them under.
    const texliveUrl = resolve(this.base, this.release.bundles.index.slice(0, this.release.bundles.index.lastIndexOf("/") + 1));
    let format = null;
    if (spec.format) {
      const info = this.release.files?.[spec.format];
      if (info) {
        format = {
          url: resolve(this.base, info.url),
          sha256: info.sha256,
          size: info.size,
          gz: spec.format.endsWith(".gz"),
        };
      }
    }
    const engine = createEngine({
      kind,
      url: workerUrl,
      base: this.base,
      texliveUrl,
      format,
      release: this.release,
      assets,
      workerName: spec.worker,
      workdir: this.workdir,
      onProgress: (progress) => this.emit("progress", progress),
      onDownload: (info) => this.emit("downloading", info),
    });
    try {
      await engine.init();
      // The engine restores its working set and unpacks bundles on demand
      // once it has this index -- the index is the only package metadata
      // needed before a compile.
      await engine.loadBundleIndex(this.bundleIndexBytes);
      // XeTeX alone needs its ICU data table: without it, in bundle mode,
      // the worker would try to fetch `icudt68l.dat` by name from the
      // endpoint (which does not exist for a bundled release) and fail, and
      // font-by-name lookups would fail too. Fetched and verified through
      // the same digest-checked path as the format bytes, then inflated
      // client-side since the release ships it gzipped (`icudt68l.dat.gz`,
      // 11 MiB, versus 27 MiB raw -- over the static-asset limit).
      if (kind === "xetex" && spec.icu) {
        const info = this.release.files?.[spec.icu];
        if (info) {
          const response = await fetchVerified(this.release, resolve(this.base, info.url), {
            sha256: info.sha256,
            size: info.size,
          });
          const gz = new Uint8Array(await response.arrayBuffer());
          if (typeof DecompressionStream === "undefined") {
            throw new Error("this browser has no DecompressionStream, needed to inflate the bundled XeTeX ICU data");
          }
          const stream = new Response(gz).body.pipeThrough(new DecompressionStream("gzip"));
          const icuBytes = new Uint8Array(await new Response(stream).arrayBuffer());
          await engine.loadIcuData(icuBytes);
        }
      }
    } catch (error) {
      engine.terminate();
      throw error;
    }
    return engine;
  }

  // -- stage ----------------------------------------------------------------

  async stage({ engine: engineName, tree, generated }) {
    const kinds = KINDS[engineName];
    if (!kinds) throw new Error(`unknown engine ${engineName}`);
    const main = tree?.main;
    if (typeof main !== "string" || !main) throw new Error("staged tree has no main file");
    const workdir = engineName === "latexml" ? "" : dirname(main);
    // Retain only sweeps the primary working directory. Restart nested
    // builds on deletion to clear parent files and helper caches too.
    const removed = (files, next) => Object.keys(files ?? {}).some((path) =>
      !Object.hasOwn(next ?? {}, resolvePath(workdir, path)));
    if (workdir !== this.workdir || (workdir && (removed(this.tree?.texts, tree.texts) || removed(this.tree?.assets, tree.assets)))) {
      await this.retire();
      this.workdir = workdir;
    }
    const rebase = (files) => Object.fromEntries(Object.entries(files ?? {}).map(([path, value]) => [relativePath(workdir, path), value]));
    this.tree = workdir ? { ...tree, main: main.split("/").at(-1), texts: rebase(tree.texts), assets: rebase(tree.assets) } : tree;
    this.engineName = engineName;
    // Engines of another project engine are dead weight now; the helpers
    // stay because any project engine may call on them.
    await this.retireWhere((kind) => !kinds.includes(kind) && !HELPER_KINDS.has(kind));
    const engines = await Promise.all(kinds.map((kind) => this.ensureEngine(kind)));
    // A .bib in the tree means a bibtex pass is likely, so start its engine
    // while TeX runs. `bibtex()` joins the start; a failure surfaces there.
    const paths = [...Object.keys(this.tree.texts ?? {}), ...Object.keys(this.tree.assets ?? {})];
    if (engineName !== "latexml" && paths.some((path) => path.endsWith(".bib"))) {
      this.ensureEngine("bibtex").catch(() => {});
    }
    // Each engine gets the tree: either swept with `retain` and only its
    // changed files rewritten, or flushed and written whole (see staging.js).
    for (const engine of engines) {
      await stageEngine(engine, this.tree, { canRetain: this.canRetain, generated });
    }
    // Generated aux/bbl/ind from an earlier pass of the same snapshot: only
    // the TeX engine reads these (dvipdfm has no use for an .aux), so they
    // go to the primary engine alone, after its tree, and are never recorded
    // as staged.
    if (generated && Object.keys(generated).length) {
      await writeFiles(engines[0], generated);
    }
    return { ok: true };
  }

  // -- tex --------------------------------------------------------------

  async tex({ engine: engineName, main }) {
    const kinds = KINDS[engineName];
    if (!kinds) throw new Error(`unknown engine ${engineName}`);
    const primary = this.engines.get(kinds[0]);
    if (!primary) throw new Error(`${engineName} was not staged`);
    const stem = stemOf(main);

    // No controller exposes a delete/unlink command -- `flushcache` is the
    // only way to clear a file, and calling it here would also drop the
    // format and every TeX Live file just preloaded. Instead, the output
    // file is overwritten with zero bytes before the pass; a run that does
    // not produce fresh output this time leaves it empty, and an empty
    // read-back is treated as "no PDF" below, which is what "delete before
    // each pass" is really protecting against: a stale PDF from a prior
    // successful pass being handed back for a run that produced nothing.
    await primary.writeFile(`${stem}.pdf`, new Uint8Array(0));
    if (engineName === "xelatex") await primary.writeFile(`${stem}.xdv`, new Uint8Array(0));
    primary.setMainFile(this.workdir ? this.tree.main : main);

    const pass = await primary.run("compilelatex");
    let pdf = pass.pdf && pass.pdf.length ? pass.pdf : null;
    let synctexRaw = pass.synctex && pass.synctex.length ? pass.synctex : null;
    let log = pass.log;
    let status = pass.status;
    let ok = pass.ok;
    // Package files (`.sty`/`.cls`) the bundle index itself says are absent
    // from the mirror -- see driver.js's `run()` and docs/specs' "Precise
    // failure messages" -- surfaced back to the controller alongside the
    // ordinary failure so it can name the package instead of "the document
    // failed to compile".
    let mirrorAbsent = pass.mirrorAbsent || [];
    const passes = [{ kind: kinds[0], phaseTimings: pass.phaseTimings ?? null, bundleStats: pass.bundleStats ?? null }];

    if (engineName === "xelatex") {
      // XeTeX's own controller hands back the .xdv content in the same
      // `pdf` field a real PDF would occupy (see driver.js's header note on
      // reply-shape quirks); it is not a PDF until dvipdfm has run.
      const xdv = pdf;
      pdf = null;
      const dvipdfm = this.engines.get("dvipdfm");
      if (pass.ok && xdv && dvipdfm) {
        await dvipdfm.writeFile(`${stem}.pdf`, new Uint8Array(0));
        await dvipdfm.writeFile(`${stem}.xdv`, xdv);
        dvipdfm.setMainFile(`${stem}.xdv`);
        const made = await dvipdfm.run("compilepdf");
        log = `${log}\n${made.log}`;
        pdf = made.ok && made.pdf && made.pdf.length ? made.pdf : null;
        ok = made.ok && !!pdf;
        status = made.status;
        mirrorAbsent = [...mirrorAbsent, ...(made.mirrorAbsent || [])];
        passes.push({ kind: "dvipdfm", phaseTimings: made.phaseTimings ?? null, bundleStats: made.bundleStats ?? null });
      } else {
        ok = false;
      }
    }
    if (!pdf) ok = false;

    // XeTeX's controller reply never carries a `synctex` field at all
    // (unlike pdfTeX's and LuaTeX's -- see driver.js's header note), but
    // XeTeX still writes the file to /work when run with synctex enabled;
    // read it back directly rather than relying on the reply shape.
    if (!synctexRaw && ok) {
      synctexRaw =
        (await primary.readFile(`${stem}.synctex`, true)) ||
        (await primary.readFile(`${stem}.synctex.gz`, true)) ||
        null;
    }
    const synctex = ok ? await ensureGzip(synctexRaw) : null;
    const outputs = await collectOutputs(primary, stem, pass.inputs);

    const transfer = [];
    if (pdf) transfer.push(pdf.buffer);
    if (synctex) transfer.push(synctex.buffer);
    const outputBuffers = {};
    for (const [path, bytes] of Object.entries(outputs)) {
      outputBuffers[path] = bytes.buffer;
      transfer.push(bytes.buffer);
    }

    // Startup timings go out once per engine start, not on every reply.
    const startup = {};
    for (const [kind, engine] of this.engines) {
      if (this.reported.has(kind) || !engine.timings) continue;
      this.reported.add(kind);
      startup[kind] = engine.timings;
    }

    const mirrorSuggestions = this.mirrorSuggestionsFor(mirrorAbsent);

    return {
      ok: true,
      status,
      timings: { startup, passes },
      pdf: pdf ? pdf.buffer : null,
      synctex: synctex ? synctex.buffer : null,
      log,
      inputs: pass.inputs,
      outputs: outputBuffers,
      mirrorAbsent,
      mirrorSuggestions,
      __transfer: transfer,
    };
  }

  // For each absent package file, the nearest name the mirror does have.
  // Names with no close match are left out.
  mirrorSuggestionsFor(absent) {
    const suggestions = {};
    if (!absent.length) return suggestions;
    if (this.packageNames === null) {
      try {
        this.packageNames = this.bundleIndexBytes ? packageNames(this.bundleIndexBytes) : [];
      } catch {
        this.packageNames = [];
      }
    }
    for (const name of absent) {
      const near = nearestPackage(name, this.packageNames);
      if (near) suggestions[name] = near;
    }
    return suggestions;
  }

  // -- bibtex / makeindex -------------------------------------------------

  async bibtex({ stem, eight }) {
    const kinds = KINDS[this.engineName];
    const primary = kinds && this.engines.get(kinds[0]);
    if (!primary) throw new Error("no staged engine to read the .aux from");
    const aux = await primary.readFile(`${stem}.aux`, true);
    if (!aux) throw new Error(`${stem}.aux is not staged`);
    const kind = eight ? "bibtex8" : "bibtex";
    const helper = await this.ensureEngine(kind);
    await helper.writeFile(`${stem}.aux`, aux);
    // BibTeX follows every `\@input{...}` in the main aux itself (a
    // multi-file document's \citation and \bibdata commands live in the
    // chapter aux files \include wrote, not in the top-level one) -- without
    // these staged too, BibTeX reports "I couldn't open auxiliary file" for
    // each and finds no citations at all.
    let auxText = new TextDecoder().decode(aux);
    for (const path of nestedAuxPaths(aux)) {
      const bytes = await copyFromPrimary(primary, helper, path);
      if (bytes) auxText += new TextDecoder().decode(bytes);
    }
    await stageProjectFiles(helper, this.tree, [".bib", ".bst"]);
    // A `\bibdata{...}` name is not always a project source file: `biblatex`
    // in backend=bibtex mode (and a plain `\begin{filecontents*}{x.bib}...`)
    // writes its .bib into the *primary engine's* own /work at compile time,
    // never into the tree this worker was staged from. Any such name that
    // `stageProjectFiles` did not already cover is read back from the
    // primary engine's filesystem instead.
    for (const name of bibdataNames(auxText)) {
      const path = `${name}.bib`;
      const alreadyStaged = pathIn(this.tree, path);
      if (alreadyStaged) continue;
      await copyFromPrimary(primary, helper, path);
    }
    const pass = await helper.run(eight ? "compilebibtex8" : "compilebibtex", { url: stem });
    const bbl = await helper.readFile(`${stem}.bbl`, true);
    const blg = (await helper.readFile(`${stem}.blg`, false)) ?? "";
    const transfer = bbl ? [bbl.buffer] : [];
    return { ok: true, status: pass.ok ? 0 : 1, bbl: bbl ? bbl.buffer : null, blg, __transfer: transfer };
  }

  async makeindex({ stem }) {
    const kinds = KINDS[this.engineName];
    const primary = kinds && this.engines.get(kinds[0]);
    if (!primary) throw new Error("no staged engine to read the .idx from");
    const idx = await primary.readFile(`${stem}.idx`, true);
    if (!idx) throw new Error(`${stem}.idx is not staged`);
    const helper = await this.ensureEngine("makeindex");
    await helper.writeFile(`${stem}.idx`, idx);
    await stageProjectFiles(helper, this.tree, [".ist"]);
    const pass = await helper.run("compilemakeindex", { url: stem });
    const ind = await helper.readFile(`${stem}.ind`, true);
    const ilg = (await helper.readFile(`${stem}.ilg`, false)) ?? "";
    const transfer = ind ? [ind.buffer] : [];
    return { ok: true, status: pass.ok ? 0 : 1, ind: ind ? ind.buffer : null, ilg, __transfer: transfer };
  }

  // -- write / read -----------------------------------------------------

  async write({ path, bytes }) {
    const kinds = this.engineName ? KINDS[this.engineName] : [];
    for (const kind of kinds) {
      const engine = this.engines.get(kind);
      if (engine) await engine.writeFile(path, new Uint8Array(bytes));
    }
    return { ok: true };
  }

  async read({ path }) {
    const kinds = this.engineName ? KINDS[this.engineName] : [];
    const primary = kinds.length ? this.engines.get(kinds[0]) : null;
    if (!primary) return { ok: true, bytes: null };
    const bytes = await primary.readFile(path, true);
    return { ok: true, bytes: bytes ? bytes.buffer : null, __transfer: bytes ? [bytes.buffer] : [] };
  }

  // -- retire -------------------------------------------------------------

  /// Terminates every engine, ready or still starting, whose kind `test`
  /// accepts.
  async retireWhere(test) {
    for (const [kind, starting] of [...this.starting]) {
      if (!test(kind)) continue;
      await starting.catch(() => {});
    }
    for (const [kind, engine] of [...this.engines]) {
      if (!test(kind)) continue;
      engine.terminate();
      this.engines.delete(kind);
      this.reported.delete(kind);
    }
  }

  async retire() {
    await this.retireWhere(() => true);
    this.tree = null;
    this.engineName = null;
    return { ok: true };
  }
}

function resolve(base, path) {
  return new URL(path, base ?? self.location.href).href;
}

/// Reads `path` from the primary engine's filesystem and, if present, mirrors
/// it into `helper`'s -- the "does the aux/bibdata name a file the primary
/// engine actually has" check `bibtex()` needs twice: once for `\@input`ed
/// nested aux files, once for `\bibdata` names a `filecontents`/biblatex
/// backend wrote at compile time rather than staged from the tree. Returns
/// the bytes, or `null` when the primary engine has no such file.
async function copyFromPrimary(primary, helper, path) {
  const bytes = await primary.readFile(path, true);
  if (!bytes) return null;
  await ensureDirs(helper, path);
  await helper.writeFile(path, bytes);
  return bytes;
}

/// The nested aux paths a `\@input{...}` line in the main aux points at
/// (from `\include`d chapters). `bytes` is the main aux's own content.
function nestedAuxPaths(bytes) {
  const text = new TextDecoder().decode(bytes);
  return [...text.matchAll(/\\@input\{([^}]+)\}/g)].map((match) => match[1]);
}

/// `\bibdata{name1,name2}` names, comma-separated, no extension -- what
/// BibTeX itself parses out of the aux to know which `.bib` files to open.
function bibdataNames(auxText) {
  const names = new Set();
  for (const match of auxText.matchAll(/\\bibdata\{([^}]*)\}/g)) {
    for (const name of match[1].split(",")) {
      const trimmed = name.trim();
      if (trimmed) names.add(trimmed);
    }
  }
  return names;
}

function pathIn(tree, path) {
  return Boolean(tree?.texts?.[path] !== undefined || tree?.assets?.[path] !== undefined);
}

async function stageProjectFiles(engine, tree, extensions) {
  if (!tree) return;
  const all = { ...(tree.texts ?? {}), ...(tree.assets ?? {}) };
  for (const [path, contents] of Object.entries(all)) {
    if (!extensions.some((ext) => path.endsWith(ext))) continue;
    await ensureDirs(engine, path);
    await engine.writeFile(path, contents);
  }
}

/// Every file in `/work` this reply cares about: the fixed extension list
/// from section 2.4, plus any nested `.aux` a `\@input{...}` line in the main
/// aux points at (multi-file documents with `\include`), plus any `.aux` the
/// recorder (`.fls`) saw being read. No controller exposes a directory
/// listing, so this is a bounded set of `readFile` probes rather than an
/// actual scan -- a probe for a file that was never written just answers
/// null and is skipped.
async function collectOutputs(engine, stem, inputs) {
  const outputs = {};
  for (const ext of OUTPUT_EXTENSIONS) {
    const path = `${stem}.${ext}`;
    const bytes = await engine.readFile(path, true);
    if (bytes && bytes.length) outputs[path] = bytes;
  }
  const nested = new Set(outputs[`${stem}.aux`] ? nestedAuxPaths(outputs[`${stem}.aux`]) : []);
  for (const path of inputs ?? []) {
    if (path.endsWith(".aux")) nested.add(path);
  }
  for (const path of nested) {
    if (outputs[path]) continue;
    const bytes = await engine.readFile(path, true);
    if (bytes && bytes.length) outputs[path] = bytes;
  }
  return outputs;
}

const worker = new Worker2();

/** @typedef {{postMessage(message: object, transfer?: Transferable[]): void}} WorkerPoster */
/** @type {WorkerPoster} */
const workerPoster = /** @type {WorkerPoster} */ (/** @type {unknown} */ (self));

self.onmessage = async (event) => {
  const message = event.data;
  const { id } = message ?? {};
  try {
    const reply = await worker.handle(message);
    if ("__transfer" in reply) {
      const { __transfer, ...rest } = reply;
      workerPoster.postMessage({ id, ...rest }, __transfer ?? []);
    } else {
      workerPoster.postMessage({ id, ...reply }, []);
    }
  } catch (error) {
    workerPoster.postMessage({ id, failed: String(error?.message || error) });
  }
};
