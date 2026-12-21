import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { call } from "../../src/lib/renderer-wasm.js";

const configured = process.env.LIBREPAPER_COMPILER_VISUAL_MARKDOWN_WASM;
const candidates = [
  configured,
  fileURLToPath(new URL("../../wasm/compiler-visual/markdown-probe.wasm", import.meta.url)),
].filter(Boolean);
const wasmPath = candidates.find(existsSync);

test("Markdown provenance keeps literal edges around escaped punctuation", async (t) => {
  if (!wasmPath) return t.skip("markdown-probe.wasm not built");
  const { instance } = await WebAssembly.instantiate(readFileSync(wasmPath), {});
  const answer = call(instance.exports, "provenance_probe", JSON.stringify({
    main: "main.md",
    texts: { "main.md": "X \\* coffee & tea." },
    capture: true,
  }));
  const result = JSON.parse(answer.text);
  assert.equal(result.error, undefined);
  const origins = result.emissions.map((item) => item.origin);
  assert.ok(origins.includes("transformed"));
  assert.ok(origins.includes("literal"));
  assert.ok(result.emissions.some((item) => item.text === " tea." && item.origin === "literal"));
});
