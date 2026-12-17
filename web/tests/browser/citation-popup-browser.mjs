// The preview's citation popup in a real browser: a page with the three
// citation shapes the renderers produce (linked Quarto, unlinked Markdown,
// LaTeXML), hovered with the mouse the way a reader would.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browser, until, pause, removeTemporary } from "../helpers/browser-driver.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const css = read("../../src/styles/document-headings.css") + "\n" + read("../../src/styles/document.css") + "\n" + read("../../src/styles/document-typography.css");
const popup = read("../../src/agent/citation-popup.js");
const page = `<!doctype html><html class="lp-dark"><head><style>${css}</style></head><body>
<p>Linked <span class="citation" data-cites="smith2020 jones2021">(<a href="#ref-smith2020" role="doc-biblioref">Smith, 2020</a>; <a href="#ref-jones2021" role="doc-biblioref">Jones, 2021</a>)</span> and unlinked <span id="plain" class="citation" data-cites="smith2020 jones2021">(Smith, 2020; Jones, 2021)</span>.</p>
<p>LaTeX <cite class="ltx_cite ltx_citemacro_cite">[<a href="#bib.bib1" class="ltx_ref" title="Rivers">1</a>]</cite>.</p>
<p style="height:1500px"></p>
<section class="references"><div class="reference" id="ref-smith2020">Smith, J. (2020). <i>Rivers</i>. Journal.</div><div class="reference" id="ref-jones2021">Jones, J. (2021). Lakes.</div></section>
<ul class="ltx_biblist"><li id="bib.bib1" class="ltx_bibitem"><span class="ltx_tag">[1]</span> J. Smith, Rivers, 2020.</li></ul>
<script type="module">import { installCitationPopup } from "/popup.js"; installCitationPopup({ document, window }); window.ready = true;</script></body></html>`;

const temp = mkdtempSync(join(tmpdir(), "librepaper-citation-popup-browser-"));
const server = createServer((request, response) => {
  const script = request.url === "/popup.js";
  response.setHeader("content-type", script ? "text/javascript" : "text/html");
  response.end(script ? popup : page);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
let tab;
try {
  tab = await browser("chromium", join(temp, "profile"), 33000 + Math.floor(Math.random() * 1000));
  await tab.resize(900, 700);
  await tab.navigate(`http://127.0.0.1:${server.address().port}/`);
  await until("the popup is installed", () => tab.evaluate("window.ready === true"));

  const state = () => tab.evaluate(`(() => {
    const p = document.querySelector("[data-librepaper-citation-popup]").shadowRoot.querySelector("[role=tooltip]");
    return { hidden: p.hidden, text: p.textContent, ids: p.querySelectorAll("[id]").length, top: p.getBoundingClientRect().top };
  })()`);
  const centre = (selector) => tab.evaluate(`(() => {
    const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, bottom: r.bottom };
  })()`);
  const move = (point) => tab.command("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none", buttons: 0 });
  const away = { x: 5, y: 650 };
  const shows = async (label, expected, absent) => {
    await until(label, async () => !(await state()).hidden && expected.test((await state()).text), 3000);
    const now = await state();
    if (absent) assert.doesNotMatch(now.text, absent, label);
    assert.equal(now.ids, 0, `${label}: the copies carry no ids`);
    return now;
  };

  // Each shape shows its entries, only after the delay, below the citation.
  for (const [selector, expected, absent] of [
    ['a[href="#ref-jones2021"]', /Lakes/, /Rivers/],
    ["#plain", /Rivers[\s\S]*Lakes/, null],
    ["a.ltx_ref", /J\. Smith, Rivers/, /Lakes/],
  ]) {
    await move(away);
    await pause(100);
    const at = await centre(selector);
    await move(at);
    assert.equal((await state()).hidden, true, `${selector}: nothing before the delay`);
    const now = await shows(selector, expected, absent);
    assert.ok(now.top >= at.bottom, `${selector}: below the citation`);
  }

  // Moving from one entry's link to the next in the same citation switches
  // the popup to that entry.
  await move(away);
  await pause(100);
  await move(await centre('a[href="#ref-smith2020"]'));
  await shows("the first entry", /Rivers/, /Lakes/);
  await move(await centre('a[href="#ref-jones2021"]'));
  await shows("the sibling entry", /Lakes/, /Rivers/);

  await move(away);
  await until("hidden after leaving", async () => (await state()).hidden, 3000);
  console.log("citation-popup-browser: three citation shapes, sibling links and leaving passed");
} finally {
  await tab?.close();
  server.close();
  removeTemporary(temp);
}
