// The reader shell, built into dist/, which the binary embeds.
//
// Two pages rather than one application with a router: the server already
// routes -- "/" is the landing page and "/docs/<slug>" is the reader -- and a
// document's own address is the thing readers pass around. Nothing is gained
// by taking that over in JavaScript.
import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { paraglideVitePlugin } from "@inlang/paraglide-js";
import { isAbsolute, resolve } from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { readFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { KATEX_PATH } from "./tools/katex-path.mjs";
import { MERMAID_PATH } from "./tools/mermaid-path.mjs";
import { oxideAssets } from "./tools/compiler-visual/oxide/assets.mjs";

// Keep experimental compilers separate from the pinned renderer URLs.
// Group worker assets under one digest so relative imports stay valid.
const experimentalFiles = new Map();
const compilerAssets = {
  name: "librepaper-compiler-assets",
  apply: "build",
  async config() {
    experimentalFiles.clear();
    const stage = (name, files) => {
      const hash = createHash("sha256");
      for (const [path, bytes] of files) hash.update(path).update(bytes);
      const dir = "assets/" + name + "-" + hash.digest("hex").slice(0, 16);
      for (const [path, bytes] of files) experimentalFiles.set(dir + path, bytes);
      return "/" + dir;
    };
    const root = process.env.LP_COMPILER_VISUAL;
    let visual = "", worker = "";
    if (root) {
      if (!isAbsolute(root)) throw Error("LP_COMPILER_VISUAL must be an absolute directory");
      visual = stage("compiler-visual", ["typst", "markdown", "citations"].map(name => {
        const file = name + "-probe.wasm";
        return ["/" + file, readFileSync(resolve(root, file))];
      }));
    }
    if (process.env.LP_Q2 === "1") {
      // Import outside Vite's config bundle to keep paths relative to the helper.
      const file = resolve(import.meta.dirname, "tools/q2/assets.mjs");
      const { q2Assets } = await import(pathToFileURL(file).href);
      const files = await q2Assets();
      for (const [path, bytes] of files) {
        if (!path.endsWith(".js")) continue;
        // Preserve the absolute keys in wasm-bindgen's import dictionary.
        const source = typeof bytes === "string" ? bytes : new TextDecoder().decode(bytes);
        files.set(path, source.replace(/(from ["'])\/pkg\//g, "$1./pkg/").replace(/(from ["'])\/src\//g, "$1../src/"));
      }
      worker = stage("q2", files) + "/q2-preview-worker.js";
    }
    return { define: {
      "import.meta.env.LP_COMPILER_VISUAL": JSON.stringify(visual),
      "import.meta.env.LP_Q2_WORKER": JSON.stringify(worker),
      "import.meta.env.LP_OXIDE": JSON.stringify(oxideAssets(process.env.LP_OXIDE_WASM, stage)),
    } };
  },
  buildStart() {
    for (const [fileName, source] of experimentalFiles) this.emitFile({ type: "asset", fileName, source });
  },
};

// Mirror URLs are supplied by the adapter; leave the same-origin worker asset
// alone while preventing Vite from copying the two unused large defaults.
const texyonMirrorAssets = {
  name: "librepaper-texyon-mirror-assets",
  enforce: "pre",
  transform(code, id) {
    const fileId = id.replaceAll("\\", "/");
    if (!fileId.endsWith("/node_modules/@texyon/wasm/dist/index.js")) return;
    if (!code.includes('this.#worker = worker;')) throw new Error("The pinned TeXyoN worker hook changed");
    code = code.replace('this.#worker = worker;', 'this.#worker = worker; options.onWorker?.(worker);');
    for (const file of ["texyon_wasm.wasm", "texyon-pack.tar.gz"]) {
      code = code.replace(`new URL("./${file}", import.meta.url).href`, '""');
    }
    return { code, map: null };
  },
};

// What this build owns in the output directory, and clears before it writes.
// The directory is shared -- the renderers and the README are put there by
// other parts of the build -- so it cannot simply be emptied; but leaving what
// this build wrote last time means a stale bundle is embedded in the binary
// alongside the fresh one, and a rule from a page that no longer exists still
// applies to the pages that do.
const clearOwnOutput = {
  name: "librepaper-clear-own-output",
  buildStart() {
    const texyonRoot = resolve(import.meta.dirname, "node_modules/@texyon/wasm");
    const notices = ["LICENSE", "THIRD_PARTY_NOTICES.md", "licenses/AGPL-3.0.txt", "licenses/GPL-2.0.txt", "licenses/LGPL-2.1.txt"]
      .map((file) => `===== ${file} =====\n${readFileSync(resolve(texyonRoot, file), "utf8")}`);
    this.emitFile({
      type: "asset",
      fileName: "assets/texyon-0.4.0-notices.txt",
      source: [
        "TeXyoN @texyon/wasm 0.4.0",
        "Release source: https://github.com/texyon-org/texyon/tree/wasm-v0.4.0",
        "Vendored dependencies: https://github.com/texyon-org/texyon/releases/tag/vendor-deps",
        ...notices,
      ].join("\n\n"),
    });
    const out = resolve(import.meta.dirname, "dist");
    rmSync(resolve(out, "assets"), { recursive: true, force: true });
    for (const page of ["index", "reader", "404", "signin", "device", "connect", "try", "viewer"]) {
      rmSync(resolve(out, `${page}.html`), { force: true });
    }
  },
};

// Vite's watch rebuild runs neither of the post-build package scripts. The
// output cleaner owns assets/, so restore the vendored KaTeX payload after
// every watched write rather than leaving the next refresh with 404s.
let watchingBuild = false;
const vendorWatchAssets = {
  name: "librepaper-vendor-watch-assets",
  apply: "build",
  configResolved(config) { watchingBuild = Boolean(config.build.watch); },
  async writeBundle() {
    if (watchingBuild) await import(`./tools/vendor-katex.mjs?watch=${Date.now()}`);
    if (watchingBuild) await import(`./tools/vendor-mermaid.mjs?watch=${Date.now()}`);
  },
};

// The workspace version and the short commit, shown in the diagnostics report.
const appVersion = /\[workspace\.package\][^[]*?\bversion\s*=\s*"([^"]+)"/.exec(
  readFileSync(resolve(import.meta.dirname, "../Cargo.toml"), "utf8"),
)?.[1] ?? "";
let appCommit = "";
try {
  appCommit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
} catch { /* a build outside a checkout has no commit */ }

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(appVersion), __APP_COMMIT__: JSON.stringify(appCommit), __KATEX__: JSON.stringify(KATEX_PATH), __MERMAID__: JSON.stringify(MERMAID_PATH) },
  root: resolve(import.meta.dirname, "pages"),
  publicDir: resolve(import.meta.dirname, "public"),
  // `configFile: false` because there is no `svelte.config.js` and none is
  // wanted: every component here is plain Svelte with no preprocessor. Said
  // out loud, because the plugin otherwise looks for one in the Vite root --
  // `pages/`, not `web/` -- and announces on every build that it did not find
  // it, which reads like something is missing.
  // The messages compile into src/lib/paraglide (generated, not committed); the
  // plugin recompiles them when a message file changes under --watch.
  // message-modules keeps the on-disk files the tests import, not virtual modules.
  plugins: [compilerAssets, texyonMirrorAssets, clearOwnOutput, vendorWatchAssets, paraglideVitePlugin({ project: resolve(import.meta.dirname, "project.inlang"), outdir: resolve(import.meta.dirname, "src/lib/paraglide"), outputStructure: "message-modules" }), tailwindcss(), svelte({ configFile: false })],
  // The pages are served from the site root by the Go-free Rust server, which
  // knows nothing about this build beyond where the files are.
  base: "/",
  resolve: {
    // Loro, to the build that does not block the main thread. See
    // src/lib/loro-web.js for what the default resolution does instead. The
    // pattern is anchored so the shim's own `loro-crdt/web` import, and
    // `loro-crdt/base64`, are left alone.
    alias: [{ find: /^loro-crdt$/, replacement: resolve(import.meta.dirname, "src/lib/loro-web.js") }],
  },
  build: {
    outDir: resolve(import.meta.dirname, "dist"),
    emptyOutDir: false, // the wasm modules and the README live there too
    // A stale bundle behind a fresh page is the failure this avoids: every
    // asset is named for a digest of its own bytes, so a browser holding the
    // previous build cannot be handed it, and the server can cache them for a
    // year without ever serving one that has moved on.
    assetsDir: "assets",
    rollupOptions: {
      input: {
        index: resolve(import.meta.dirname, "pages/index.html"),
        reader: resolve(import.meta.dirname, "pages/reader.html"),
        notfound: resolve(import.meta.dirname, "pages/404.html"),
        signin: resolve(import.meta.dirname, "pages/signin.html"),
        device: resolve(import.meta.dirname, "pages/device.html"),
        connect: resolve(import.meta.dirname, "pages/connect.html"),
        // The PDF frame, served on the documents origin. It is a page of its
        // own rather than a mode of the reader because it is not the reader:
        // it lives with the document, behind the document's CSP, and the
        // pdf.js it pulls in must never end up in the shell's bundle.
        viewer: resolve(import.meta.dirname, "pages/viewer.html"),
      },
    },
    // The typst module is thirty megabytes; nothing here comes close, and a
    // warning about a 600 KB chunk would be noise.
    chunkSizeWarningLimit: 2000,
    target: "es2022",
  },
});
