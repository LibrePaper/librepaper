// The preview's in-place morph, run in a real browser: unchanged nodes must
// keep their identity (no image blink), and the target must always end up
// identical to the source, whatever moved, was renumbered, added or removed.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";

const morphSource = readFileSync(fileURLToPath(new URL("../../src/agent/morph.js", import.meta.url)), "utf8");
const temporary = mkdtempSync(join(tmpdir(), "librepaper-morph-"));
const page_html = `<!doctype html><body><script type="module">
import { morphChildren } from "/morph.js";
const para = (n, text, id) => '<p id="S1.p' + id + '" data-sourcepos="1:' + n + '">' + text + ' <a href="#S1.p' + id + '">ref</a></p>';
const image = '<img id="S1.F1" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">';
const parse = (html) => new DOMParser().parseFromString("<body>" + html + "</body>", "text/html").body;

function countSerializations(target, source) {
  const old = [...target.children], fresh = [...source.children];
  const counts = new Map([...old, ...fresh].map((node) => [node, 0]));
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "outerHTML");
  Object.defineProperty(Element.prototype, "outerHTML", {
    ...descriptor,
    get() {
      if (counts.has(this)) counts.set(this, counts.get(this) + 1);
      return descriptor.get.call(this);
    },
  });
  try {
    morphChildren(target, source);
  } finally {
    Object.defineProperty(Element.prototype, "outerHTML", descriptor);
  }
  return {
    old: old.map((node) => counts.get(node)),
    fresh: fresh.map((node) => counts.get(node)),
  };
}

// Run one morph from a fresh target and report on identity and mutations.
window.run = (before, after) => {
  const target = document.createElement("div");
  target.innerHTML = before;
  document.body.append(target);
  const source = parse(after);
  const tagged = [...target.children];
  tagged.forEach((node, i) => { node.expando = i; });
  const records = [];
  const observer = new MutationObserver(() => {});
  observer.observe(target, { subtree: true, attributes: true, characterData: true, childList: true });
  const serializations = countSerializations(target, source);
  records.push(...observer.takeRecords());
  observer.disconnect();
  const result = {
    equal: target.innerHTML === source.innerHTML,
    mutations: records.length,
    serializations,
    types: [...new Set(records.map((r) => r.type))],
    survivors: [...target.children].map((node) => node.expando),
    imgSame: target.querySelector("img")?.expando === tagged.findIndex((n) => n.localName === "img"),
  };
  target.remove();
  return result;
};
window.repeatMorph = () => {
  const target = document.createElement("div");
  target.style.cssText = "height: 40px; overflow: auto";
  const source = parse('<p style="height: 200px"><a id="ref" href="#note">original</a></p>');
  target.innerHTML = source.innerHTML;
  document.body.append(target);
  target.scrollTop = 30;
  const link = target.querySelector("a");
  morphChildren(target, source);
  link.textContent = "local edit";
  source.querySelector("a").href = "#revised";
  morphChildren(target, source);
  const result = {
    equal: target.innerHTML === source.innerHTML,
    sameLink: target.querySelector("a") === link,
    scrollTop: target.scrollTop,
  };
  target.remove();
  return result;
};
window.inputs = { para, image };
window.ready = true;
</script>`;

let server, page;
try {
  server = createServer((request, response) => {
    if (request.url === "/morph.js") {
      response.setHeader("content-type", "text/javascript; charset=utf-8");
      response.end(morphSource);
    } else {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(page_html);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  page = await browser(process.env.BROWSER || "chromium", join(temporary, "profile"), 24000 + Math.floor(Math.random() * 10000));
  await page.navigate(`http://127.0.0.1:${server.address().port}/`);
  await until("morph page ready", () => page.evaluate("window.ready === true"), 10000);

  // Documents are built page-side from small helpers; each case is an
  // expression that returns the run() report.
  const doc = (texts, ids, withImg = true) => `(() => {
    const { para, image } = window.inputs;
    const texts = ${JSON.stringify(texts)}, ids = ${JSON.stringify(ids)};
    return texts.map((t, i) => para(i + 1, t, ids[i]) + (${withImg} && i === 1 ? image : "")).join("");
  })()`;
  const run = (before, after) => page.evaluate(`window.run(${before}, ${after})`);
  const five = ["alpha", "beta", "gamma", "delta", "epsilon"];
  const ids = [1, 2, 3, 4, 5];

  let result = await run(doc(five, ids), doc(five, ids));
  assert.equal(result.equal, true);
  assert.equal(result.mutations, 0, "identical source makes no mutations");
  for (const counts of Object.values(result.serializations)) {
    assert.ok(counts.every((count) => count === 0), "matching siblings need no HTML serialization");
  }

  result = await run(doc(five, ids), doc(["alpha", "beta", "gamma changed", "delta", "epsilon"], ids));
  assert.equal(result.equal, true);
  assert.deepEqual(result.survivors, [0, 1, 2, 3, 4, 5], "every node survives a word change (image included)");
  assert.deepEqual(result.types, ["characterData"], "only character data mutates");
  assert.equal(result.imgSame, true);

  result = await run(doc(five, ids), doc(["new", ...five], [1, 2, 3, 4, 5, 6]));
  assert.equal(result.equal, true);
  assert.equal(result.imgSame, true, "the image is never recreated on insertion with renumbered ids");
  assert.equal(result.survivors.filter((s) => s != null).length, 6, "old nodes are reused despite renumbering");

  result = await run(doc(five, ids), doc(["alpha", "beta", "delta", "epsilon"], ids));
  assert.equal(result.equal, true);
  assert.equal(result.imgSame, true);
  assert.equal(result.survivors.filter((s) => s != null).length, 5, "deletion keeps the rest");

  result = await run(doc(five, ids), doc(["alpha", "delta", "beta", "gamma", "epsilon"], ids));
  assert.equal(result.equal, true);
  assert.equal(result.imgSame, true);
  assert.equal(result.survivors.filter((s) => s != null).length, 6, "reordering moves nodes rather than recreating them");

  const duplicate = (id) => '<section><p id="' + id + '" data-sourcepos="1:' + id + '">' +
    '<a href="#' + id + '">duplicate</a></p></section>';
  const stable = "<p>stable</p>";
  result = await run(
    JSON.stringify(duplicate(1) + duplicate(2) + stable),
    JSON.stringify(stable + duplicate(3) + duplicate(4)),
  );
  assert.equal(result.equal, true, "nested volatile attributes follow the fresh document");
  assert.deepEqual(result.survivors, [2, 0, 1], "duplicate signatures match in original order");
  assert.deepEqual(result.types.sort(), ["attributes", "childList"]);

  const repeated = await page.evaluate("window.repeatMorph()");
  assert.equal(repeated.equal, true,
    "a later morph sees changes to previously matched nodes on both sides");
  assert.equal(repeated.sameLink, true, "a word edit preserves the link");
  assert.equal(repeated.scrollTop, 30, "a word edit preserves the scroll position");

  console.log("morph-browser: identity, mutations, serialization, reorder and repeated morph passed");
} finally {
  await page?.close?.();
  if (server) await new Promise((resolve) => server.close(resolve));
  removeTemporary(temporary);
}
