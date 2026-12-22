import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { call } from "../../src/lib/renderer-wasm.js";
import { modulePath } from "../../tools/compiler-visual/assets.mjs";

const configured = process.env.LIBREPAPER_COMPILER_VISUAL_MARKDOWN_WASM;
const candidates = [configured, modulePath("markdown")].filter(Boolean);
const wasmPath = candidates.find(existsSync);

test("Markdown provenance keeps literal edges around escaped punctuation", async (t) => {
  if (!wasmPath) return t.skip("visual-markdown.wasm not fetched");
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
