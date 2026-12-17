import assert from "node:assert/strict";
import test from "node:test";
import { createPreviews } from "../../web/src/lib/prosemirror/previews.js";

for (const format of ["latex", "typst"]) {
  test(`${format}: an empty target list cancels scheduled previews and publishes an empty map`, context => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const previews = createPreviews(format);
    let prior = 0, empty = 0;
    previews.prepare("Unsupported native source", ["Unsupported native source"], () => prior++);
    previews.prepare("Ordinary prose", [], result => {
      assert.equal(result instanceof Map, true);
      assert.equal(result.size, 0);
      empty++;
    });
    assert.equal(empty, 1, "empty targets do not wait for a render timer");
    context.mock.timers.tick(1000);
    assert.equal(prior, 0);
    assert.equal(empty, 1);
    previews.destroy();
    previews.prepare("Ordinary prose", [], () => empty++);
    assert.equal(empty, 1, "destroyed previews publish nothing");
  });
  test(`${format}: nonempty targets retain their deferred render`, context => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const previews = createPreviews(format);
    let calls = 0;
    // A mismatched target returns the fallback map before compiler loading.
    previews.prepare("Ordinary prose", ["different native source"], result => {
      calls++;
      assert.equal(result.get(0), "");
    });
    assert.equal(calls, 0);
    context.mock.timers.tick(100);
    assert.equal(calls, 1);
    previews.destroy();
  });
}
