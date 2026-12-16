import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const template = join(root, "web/src/templates/article/typst/main.typ");

function typst(args) {
  return execFileSync("typst", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

test("article template renders semantic HTML and still compiles to PDF", t => {
  try {
    typst(["--version"]);
  } catch {
    t.skip("Typst CLI is unavailable");
    return;
  }
  const cache = process.env.XDG_CACHE_HOME || join(process.env.HOME || "", ".cache");
  const packageDir = join(cache, "typst/packages/preview/arkheion/0.1.2");
  try {
    readFileSync(join(packageDir, "typst.toml"));
  } catch {
    t.skip("Arkheion 0.1.2 is not cached; regression test does not use the network");
    return;
  }

  const dir = mkdtempSync(join(tmpdir(), "librepaper-article-html-"));
  try {
    const source = readFileSync(template, "utf8").replaceAll("{{title}}", "Regression Article").replaceAll("{{author}}", "Ada Example");
    writeFileSync(join(dir, "main.typ"), source);
    copyFileSync(join(dirname(template), "references.bib"), join(dir, "references.bib"));
    typst(["compile", "--features", "html", join(dir, "main.typ"), join(dir, "article.html")]);
    const html = readFileSync(join(dir, "article.html"), "utf8");
    assert.match(html, /<h1\b[^>]*>\s*Regression Article/);
    assert.match(html, /Ada Example/);
    assert.match(html, /<h2\b[^>]*>\s*1(?:\.1)?\s+Introduction/);
    assert.match(html, /<h2\b[^>]*>[^<]*(?:References|Bibliography)/i);
    assert.match(html, /<math\b/);
    const bibliography = html.match(/<section[^>]+role="doc-bibliography"[^>]*>([\s\S]*?)<\/section>/)?.[1];
    assert.ok(bibliography);
    assert.equal(bibliography.match(/<li\b/g)?.length, 4);
    for (const name of ["Shannon", "Efron", "Rubin", "Breiman"]) assert.ok(bibliography.includes(name));
    typst(["compile", join(dir, "main.typ"), join(dir, "article.pdf")]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
