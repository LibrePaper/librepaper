import { compilerAssets } from "../../../tools/compiler-visual/vite.mjs";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { loroAlias } from "../../helpers/loro.mjs";
import { createServer } from "node:http";
import { readFileSync, statSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { ephemeralMirror } from "../../helpers/ephemeral-mirror.mjs";

const webRoot = fileURLToPath(new URL("../../..", import.meta.url));
const corpusRoot = fileURLToPath(new URL("./", import.meta.url));
const wasmRoot = resolve(webRoot, "wasm");
const mime = { ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".woff2": "font/woff2" };

export async function startServer({ mirror, entry = resolve(corpusRoot, "page.mjs"), org = false } = {}) {
  const assets = new Map();
  const output = await build({
    configFile: false,
    plugins: [compilerAssets, svelte({ configFile: false })],
    resolve: { alias: loroAlias },
    root: webRoot,
    publicDir: false,
    logLevel: "silent",
    worker: { format: "es" },
    build: {
      write: false,
      rollupOptions: { input: entry },
    },
  });
  let jsPath;
  for (const item of [output].flat().flatMap(result => result.output ?? [])) {
    assets.set(`/${item.fileName}`, Buffer.from(item.type === "asset" ? item.source : item.code));
    if (item.type === "chunk" && item.isEntry) jsPath = `/${item.fileName}`;
  }
  const cssPaths = [...assets.keys()].filter(path => path.endsWith(".css"));
  if (!jsPath) throw new Error("Vite did not emit the corpus page bundle");
  const localMirror = mirror ? await ephemeralMirror(mirror) : null;
  const sha = Object.fromEntries(["typst", "typst-syntax", ...(org ? ["org"] : [])].map(name => {
    const bytes = readFileSync(resolve(wasmRoot, `${name}.wasm`));
    return [name, createHash("sha256").update(bytes).digest("hex")];
  }));

  const server = createServer((request, response) => {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    if (pathname === "/") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html>
        <meta charset="utf-8">
        ${cssPaths.map(path => `<link rel="stylesheet" href="${path}">`).join("")}
        <style>
          body { margin:0; display:flex; gap:12px; font:14px sans-serif; background:#f4f4f4 }
          body>section { width:800px }
          body>section>h2 { height:24px; margin:8px 0 }
          #visual,#preview { box-sizing:border-box; width:800px; height:850px; border:1px solid #bbb; background:white }
          #visual { overflow:auto; padding:24px }
          #preview { display:block }
        </style>
        <section><h2>Visual</h2><main id="visual" class="pm-paper"></main></section>
        <section><h2>HTML preview</h2><iframe id="preview" sandbox=""></iframe></section>
        <script>
          window.LIBREPAPER_MODULES = {
            ${org ? `org: "/wasm/${sha.org}/org.wasm",` : ""}
            typst: "/wasm/${sha.typst}/typst.wasm",
            "typst-syntax": "/wasm/${sha["typst-syntax"]}/typst-syntax.wasm"
          };
          window.corpusLatexBase = ${JSON.stringify(localMirror?.latexUrl ?? null)};
        </script>
        <script type="module" src="${jsPath}"></script>`);
      return;
    }
    if (assets.has(pathname)) {
      const body = assets.get(pathname);
      response.writeHead(200, { "content-type": mime[extname(pathname)] ?? "application/octet-stream", "content-length": body.length });
      response.end(body);
      return;
    }
    const match = pathname.match(/^\/wasm\/([a-f0-9]{64})\/((?:typst(?:-syntax)?|org)\.wasm)$/);
    if (match && match[1] === sha[match[2].replace(/\.wasm$/, "")]) {
      const path = resolve(wasmRoot, match[2]);
      if (path.startsWith(wasmRoot + sep) && statSync(path).isFile()) {
        const body = readFileSync(path);
        response.writeHead(200, { "content-type": "application/wasm", "content-length": body.length });
        response.end(body);
        return;
      }
    }
    response.writeHead(404).end();
  });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    latexUrl: localMirror?.latexUrl ?? null,
    async close() {
      await new Promise((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
      if (localMirror) {
        await new Promise(resolveClose => localMirror.server.close(resolveClose));
        rmSync(localMirror.tls, { recursive: true, force: true });
      }
    },
  };
}
