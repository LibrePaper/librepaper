import assert from "node:assert/strict";
import test from "node:test";
import { sha256HexSync } from "../../src/lib/sha256-sync.js";
import { sha256 } from "../../src/lib/results-hash.js";
import { cellFingerprint, expandedCells, expandedInlines, inlineFingerprint, quartoSidecar, quartoSidecarSync } from "../../src/lib/engines/quarto.js";

const subtleHex = async (text) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (byte) => byte.toString(16).padStart(2, "0")).join("");

test("known SHA-256 vectors", () => {
  assert.equal(sha256HexSync(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(sha256HexSync("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(sha256HexSync("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"), "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
});

test("a message spanning several 64-byte blocks matches Web Crypto", async () => {
  for (const text of ["a".repeat(1000), "b".repeat(55), "c".repeat(56), "d".repeat(64), "e".repeat(119)]) {
    assert.equal(sha256HexSync(text), await subtleHex(text));
  }
});

test("non-ASCII text is hashed as UTF-8 and matches sha256 from results-hash", async () => {
  const text = "é😀 ünïcode";
  assert.equal(sha256HexSync(text), await sha256(text));
  assert.match(sha256HexSync(text), /^[0-9a-f]{64}$/);
});

test("quartoSidecarSync matches quartoSidecar", async () => {
  const path = "paper.qmd";
  const source = [
    "---",
    "title: T",
    "---",
    "",
    "```{r}",
    "1 + 1",
    "```",
    "",
    "```{r}",
    "#| label: fig-a",
    "plot(1)",
    "```",
    "",
    "Value `{r} 1+1` here.",
    "",
  ].join("\n");
  const cells = expandedCells(source, { path });
  const inlines = expandedInlines(source, { path });
  assert.equal(cells.length, 2);
  assert.equal(inlines.length, 1);
  const results = {
    cells: [
      { fingerprint: await cellFingerprint(cells[0]), label: "", html: "<p>one</p>" },
      { fingerprint: "stale", label: "fig-a", html: "<p>two</p>" },
    ],
    inlines: [{ fingerprint: await inlineFingerprint(inlines[0]), html: "2" }],
  };
  const strings = {};
  const asynchronous = await quartoSidecar(source, { path, results, strings });
  const synchronous = quartoSidecarSync(source, { path, results, strings });
  assert.deepEqual(synchronous, asynchronous);
  assert.deepEqual(synchronous.outputs.map((output) => [output.html, output.stale]), [["<p>one</p>", false], ["<p>two</p>", true]]);
  assert.deepEqual(synchronous.inlines.map((inline) => inline.html), ["2"]);
});
