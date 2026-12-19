// Regression checks for the reader and PDF viewer fixes of librepaper#k5xf.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createFind } from "../../src/lib/pdf/find.js";

const read = (path) => readFileSync(new URL(`../../src/${path}`, import.meta.url), "utf8");
const reader = read("components/Reader.svelte");
const editor = read("components/Editor.svelte");
const render = read("lib/pdf/render.js");
const frame = read("agent/frame.js");
const resources = read("lib/latex/resources.js");

// The offline copy is marked ready only when every lazy chunk loaded.
assert.match(reader, /return results\.every\(\(result\) => result\.status === "fulfilled"\)/);
assert.match(reader, /if \(await prefetchLazyPanels\(\) && await cacheCurrentShell\(\)\) await markShellReady/);
// A failed palette or settings load says so and does not open the palette.
assert.match(reader, /try \{ await lazy\.commandPalette\.load\(\); \} catch \{ lazyFailed\(\); return; \} commandPalette = true/);
assert.match(reader, /try \{ await lazy\.settings\.load\(\); \} catch \{ lazyFailed\(\); return; \}/);

// A plain preview click moves the source caret only when the two are linked.
assert.match(reader, /function followPreviewClick\(offset, pdfPoint = null\) \{\n    if \(!linked \|\|/);

// Revealing a collaborator does not take the focus.
assert.match(editor, /function show\(id, \{ focus = true, announce = true \} = \{\}\) \{[\s\S]*?focusSource = focus;[\s\S]*?prepareSource\(focus\);[\s\S]*?mountSource\(host, focus\)/);
assert.match(editor, /function prepareSource\(focus\) \{[\s\S]*?if \(focus\) view\.focus\(\)/);
assert.match(editor, /export function revealPeer\([^\n]+\) \{[\s\S]*?show\(id, \{ focus: false \}\);\s*if \(useProseMirror \|\| !view\) return;\s*const length/);

// The page break is put against the layer, and the old document's builder
// outlives a new render until the swap.
assert.match(render, /layer\.prepend\(gap\("\\n\\n"\)\)/);
assert.doesNotMatch(render, /first\.before\(gap/);
assert.match(render, /const gone = \(\) => stopped;/);

// Finding text on an unbuilt page first reveals the page. Once the text
// layer has coordinates, refresh scrolls to the match itself.
{
  let built = false;
  const scrolls = [];
  const results = [];
  const node = { data: "A distinct phrase" };
  const page = {
    dataset: { page: "2" },
    querySelectorAll: () => [node],
    scrollIntoView: (options) => scrolls.push(options),
  };
  const mocks = {
    NodeFilter: { SHOW_TEXT: 4 },
    document: {
      createTreeWalker: () => {
        let current = node;
        return { nextNode: () => {
          const next = current;
          current = null;
          return next;
        } };
      },
      createRange: () => ({
        setStart() {},
        setEnd() {},
        getBoundingClientRect: () => built
          ? { top: 450, left: 20, right: 70, width: 50, height: 20 }
          : { width: 0, height: 0 },
      }),
    },
    window: {
      innerHeight: 600, innerWidth: 800,
      scrollBy: (options) => scrolls.push(options),
    },
  };
  const original = Object.getOwnPropertyDescriptors(globalThis);
  try {
    Object.assign(globalThis, mocks);
    const find = createFind({
      root: () => ({
        querySelectorAll: () => [page],
        querySelector: (selector) => selector === '.page[data-page="2"]' ? page : null,
      }),
      onresult: (result) => results.push(result),
    });
    find.search("distinct", 0, 1);
    assert.deepEqual(scrolls, [{ block: "center", behavior: "instant" }]);
    built = true;
    find.refresh();
    assert.deepEqual(scrolls.at(-1), { top: 160, left: 0, behavior: "smooth" });
    assert.deepEqual(results, [{ current: 1, total: 1 }, { current: 1, total: 1 }]);
  } finally {
    for (const name of Object.keys(mocks)) {
      if (original[name]) Object.defineProperty(globalThis, name, original[name]);
      else delete globalThis[name];
    }
  }
}

// Lazy page builds do not republish the whole document.
assert.match(frame, /new MutationObserver\(onMutations\)/);

// The bundle index is verified against the release itself, not a copy with another digest.
assert.doesNotMatch(resources, /digest: release\.id/);
