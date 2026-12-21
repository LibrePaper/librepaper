import assert from "node:assert/strict";
import test from "node:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepare, probes } from "./prepare.mjs";
import { oxideFiles } from "./oxide/assets.mjs";

function fixture(t) {
  const web = mkdtempSync(join(tmpdir(), "visual-test-"));
  t.after(() => rmSync(web, { recursive: true, force: true }));
  const tools = join(web, "tools/compiler-visual");
  for (const dir of ["markdown", "typst", "citations", "org", "oxide/wasm", "oxide/latexml-provenance/src"]) {
    mkdirSync(join(tools, dir), { recursive: true });
  }
  for (const file of ["stage.sh", "oxide/oxide.ref", "org/observer.patch", "wasm-probe.rs"]) writeFileSync(join(tools, file), "");
  return { web, tools };
}

test("prebuilt directories must be absolute and are never populated by the build", t => {
  const { web } = fixture(t);
  const env = { LP_COMPILER_VISUAL: join(web, "a"), LP_OXIDE_WASM: join(web, "b") };
  assert.deepEqual(prepare(web, env), { visual: env.LP_COMPILER_VISUAL, oxide: env.LP_OXIDE_WASM });
  assert.equal(existsSync(env.LP_COMPILER_VISUAL), false);
  assert.throws(() => prepare(web, { ...env, LP_OXIDE_WASM: "relative" }), /absolute/);
});

test("compiler builds reuse complete outputs and invalidate only changed sources", { skip: process.platform === "win32" }, t => {
  const { web, tools } = fixture(t);
  writeFileSync(join(tools, "build.sh"), 'cd "$LP_COMPILER_VISUAL" && touch ' + probes.join(" "));
  writeFileSync(join(tools, "oxide/wasm/build.sh"), 'mkdir "$1/dist" && cd "$1/dist" && touch ' + oxideFiles.join(" "));
  const { visual, oxide } = prepare(web, { PATH: process.env.PATH });
  const env = { PATH: "" };
  assert.deepEqual(prepare(web, env), { visual, oxide });
  appendFileSync(join(tools, "oxide/oxide.ref"), "changed");
  assert.deepEqual(prepare(web, { ...env, LP_OXIDE_WASM: oxide }), { visual, oxide });
  assert.throws(() => prepare(web, env), /ENOENT/);
  rmSync(join(visual, probes[0]));
  assert.throws(() => prepare(web, { ...env, LP_OXIDE_WASM: oxide }), /ENOENT/);
});
