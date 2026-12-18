// The wrapper, engine and initial pack must come from the same npm release.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const pins = readFileSync(new URL("../../../assets.lock", import.meta.url), "utf8")
  .split(/\r?\n/).map((line) => line.replace(/#.*$/, "").trim().split(/\s+/));
for (const [name, packaged] of [["texyon.wasm", "texyon_wasm.wasm"], ["texyon-pack.tar.gz", "texyon-pack.tar.gz"]]) {
  test(`the pinned ${name} matches @texyon/wasm byte for byte`, (t) => {
    const file = new URL(`../../node_modules/@texyon/wasm/dist/${packaged}`, import.meta.url);
    if (!existsSync(file)) return t.skip("web/node_modules/@texyon/wasm artifact missing");
    const pin = pins.find((fields) => fields[0] === name);
    assert.ok(pin?.[3], `assets.lock has no ${name} row`);
    assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), pin[3]);
  });
}
