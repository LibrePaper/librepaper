// Run the real TeXyoN worker through preview, an edit and PDF export.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "vite";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";

async function smoke() {
  const adapter = await import("/src/lib/latex/texyon.js");
  const project = "texyon-smoke";
  const tree = (word) => ({
    main: "main.tex",
    texts: {
      "main.tex": String.raw`\documentclass{article}
\begin{document}
Page ${word}.
\newpage Page two.
\newpage Page three.
\end{document}`,
    },
    assets: {},
  });
  const preview = async (input) => {
    let complete;
    const allPages = new Promise((resolve) => { complete = resolve; });
    const onTail = (pages) => {
      if (pages.length === 3) complete(pages);
    };
    const result = await adapter.compile(input, { project, texyonPreview: { viewport: [0, 1], onTail } });
    if (!result.ok) throw new Error(result.log);
    if (result.pdf || !result.texyonPages[0]?.svg) throw new Error("Expected a live SVG preview");
    // A short document can finish in the first pass.
    onTail(result.texyonPages);
    const pages = await allPages;
    if (!pages.every((page) => page.svg?.includes("<svg"))) throw new Error("Missing page SVG");
    return pages[0].svg;
  };
  try {
    const first = await preview(tree("one"));
    const edited = tree("updated");
    const changed = await preview(edited);
    const exported = await adapter.compile(edited, { project });
    if (!exported.ok) throw new Error(exported.log);
    return { changed: first !== changed, header: new TextDecoder().decode(exported.pdf.slice(0, 5)) };
  } finally {
    await adapter.cancel();
  }
}

const scratch = mkdtempSync(join(tmpdir(), "librepaper-texyon-browser-"));
let server, tab;
try {
  server = await createServer({
    root: resolve(import.meta.dirname, "../.."),
    configFile: false,
    server: { host: "127.0.0.1", port: 0 },
    // The worker, module and support pack resolve relative to the package.
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: "texyon-smoke",
      configureServer(server) {
        server.middlewares.use("/", (request, response, next) => {
          if (request.url !== "/") return next();
          response.setHeader("Content-Type", "text/html");
          response.end("<!doctype html><body></body>");
        });
      },
    }],
  });
  await server.listen();
  tab = await browser(process.argv[2] || "chromium", join(scratch, "profile"), 23000 + Math.floor(Math.random() * 1000));
  await tab.navigate(server.resolvedUrls.local[0]);
  // A cold worker can outlast the driver's single evaluation timeout.
  await tab.evaluate(`void (${smoke})().then(
    result => { window.smoke = result; },
    error => { window.smoke = { error: String(error.stack || error) }; }
  )`);
  const result = await until("TeXyoN preview and export", () => tab.evaluate("window.smoke"), 120000);
  assert.deepEqual(result, { changed: true, header: "%PDF-" });
} finally {
  await tab?.close();
  await server?.close();
  removeTemporary(scratch);
}
