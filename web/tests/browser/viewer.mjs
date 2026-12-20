// The PDF viewer, and a comment anchored into one, in a real browser.
//
// The bet behind LaTeX in the viewer, in one sentence: a LaTeX document is a
// hard case for the same anchoring, not a new anchoring. This is what decides whether
// that is true. It draws the corpus' `article/` -- written to carry a
// hyphenated line end, a page break inside a sentence, a footnote and an `fi`
// ligature on purpose -- into the viewer page the server serves on the
// documents origin, walks it with the agent that walks every other document,
// and asks `anchorOne` for each of those four passages. What it reports is
// the miss rate, because the spec accepts tolerance and a number is the only
// honest way to say how much was needed.
//
// It needs a PDF, which needs a TeX Live. Without one it skips with a message
// rather than failing, the way the mirror checks do:
// `node tools/test/latex/texlive.mjs --viewer-pdfs` is what makes it run.
//
// Headless Chromium over the DevTools protocol, the same way
// `browser-smoke.mjs` and `latex-browser.mjs` do it.

import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, extname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { browser, removeTemporary } from "../helpers/browser-driver.mjs";
import { assertFreshDist } from "../helpers/fresh-dist.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(dirname(dirname(HERE)));
const SHELL = join(REPO, "web", "dist");
const CORPUS = join(REPO, "tools", "test", "latex", "corpus");

const ARTICLE = join(CORPUS, "article", "main.pdf");
const PAPER = join(CORPUS, "paper", "main.pdf");

// A PDF of many text pages, written here so the check does not depend on a
// TeX Live: enough pages that drawing all of them takes longer than the
// message that says the first ones are on screen.
function longPdf(pages) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const kids = [];
  for (let number = 1; number <= pages; number++) {
    const body = Array.from({ length: 40 }, (_, line) => `BT /F1 12 Tf 50 ${740 - line * 16} Td (Page ${number} line ${line}) Tj ET`).join("\n");
    kids.push(`${objects.length + 1} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`);
    objects.push(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages} >>`;
  let out = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((object, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
const LONG = longPdf(150);

if (!existsSync(join(SHELL, "viewer.html"))) {
  console.log("viewer: no built shell at web/dist; skipping (run `make web`)");
  process.exit(0);
}
assertFreshDist("viewer");
if (!existsSync(ARTICLE) || !existsSync(PAPER)) {
  console.log("viewer: no corpus PDFs; skipping (run `node tools/test/latex/texlive.mjs --viewer-pdfs`)");
  process.exit(0);
}

let failures = 0;
const results = [];
function check(what, condition, detail = "") {
  results.push({ what, ok: Boolean(condition), detail });
  if (!condition) failures += 1;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* -------------------------------------------------------------- the server */

// The shell as the Rust server serves it on the documents origin: the pages
// and their assets, `/frame.js`, and the frame script injected into
// `viewer.html`. Anything this gets wrong is a difference between the test
// and the server, so it is kept to the two rules that matter -- the frame
// script goes in before `</body>`, and the assets are reachable from the
// same origin, which is what the page's own `script-src 'self'` requires.
const PORT = 8700 + Math.floor(Math.random() * 300);
const BASE = `http://localhost:${PORT}`;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".pdf": "application/pdf",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
};

// A parent for the frame. The agent posts to `parent` and takes messages from
// `parent` only, so a viewer with nothing above it is a viewer nothing can be
// sent to; this is the sidebar's half, cut down to what the checks need.
const HARNESS = `<!doctype html><meta charset="utf-8"><body>
<iframe id="frame" src="/viewer.html" style="width:900px;height:700px;border:0"></iframe>
<script type="module">
import { anchorOne, flatten } from "/src/lib/anchor.js";
const frame = document.getElementById("frame");
window.seen = { ready: [], selection: [] };
addEventListener("message", (event) => {
  const message = event.data;
  if (!message || message.librepaper !== true) return;
  if (message.type === "ready") window.seen.ready.push(message.text);
  if (message.type === "selection") window.seen.selection.push(message.selector);
});
window.sendPdf = async (path, frameGeneration = 0) => {
  const bytes = await fetch(path).then((r) => r.arrayBuffer());
  window.seen.ready.length = 0;
  frame.contentWindow.postMessage({ librepaper: true, type: "preview", pdf: bytes, frameGeneration }, "*", [bytes]);
};
// How many canvases hold pixels. A canvas nothing was drawn into is
// transparent; pdf.js paints a page on white.
window.hasInk = (canvas) => Boolean(
  canvas && canvas.getContext("2d").getImageData(0, 0, 1, 1).data[3] > 0,
);
window.pageState = () => {
  const doc = frame.contentDocument;
  const pages = [...doc.querySelectorAll(".page")];
  const painted = pages.filter((page) => window.hasInk(page.querySelector("canvas")));
  const view = frame.contentWindow;
  const margin = Math.max(view.innerHeight, view.innerWidth);
  return {
    total: pages.length,
    inked: painted.length,
    first: painted.includes(pages[0]),
    distant: painted.filter((page) => {
      const rect = page.getBoundingClientRect();
      return rect.bottom < -margin || rect.top > view.innerHeight + margin;
    }).length,
  };
};
// The count taken in the same task as the viewer's drawn message.
window.atDrawn = null;
addEventListener("message", (event) => {
  if (event.data?.librepaper === true && event.data.type === "viewer-drawn") {
    window.atDrawn = { generation: event.data.frameGeneration, ...window.pageState() };
  }
});
window.text = () => window.seen.ready.at(-1) || "";
// The sidebar's own job: take a selector, find it in the published text, and
// send the offsets back for painting. Exactly what \`Reader.svelte\` does.
window.anchor = (selector) => {
  const text = window.text();
  return anchorOne(text, selector, flatten(text));
};
window.paint = (ranges) =>
  frame.contentWindow.postMessage({ librepaper: true, type: "highlight", ranges }, "*");
window.doc = () => frame.contentDocument;
window.ready = true;
</script></body>`;

const server = createServer((request, response) => {
  const path = new URL(request.url, BASE).pathname;
  if (path === "/" || path === "/harness.html") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(HARNESS);
    return;
  }
  if (path === "/pdf/article") return sendFile(response, ARTICLE);
  if (path === "/pdf/paper") return sendFile(response, PAPER);
  if (path === "/pdf/long") {
    response.writeHead(200, { "content-type": "application/pdf" }).end(LONG);
    return;
  }
  // The sources the harness imports directly -- the anchoring is the module
  // the reader uses, not a copy of it.
  if (path.startsWith("/src/")) return sendFile(response, join(REPO, "web", path.slice(1)));
  const file = join(SHELL, path.replace(/^\/+/, ""));
  if (!file.startsWith(SHELL) || !existsSync(file)) {
    response.writeHead(404).end("not found");
    return;
  }
  if (path === "/viewer.html") {
    const page = readFileSync(file, "utf8").replace(
      "</body>",
      `<script src="/frame.js?reader=${BASE}"></script></body>`,
    );
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(page);
    return;
  }
  sendFile(response, file);
});

function sendFile(response, file) {
  if (!existsSync(file)) {
    response.writeHead(404).end("not found");
    return;
  }
  response.writeHead(200, {
    "content-type": TYPES[extname(file)] || "application/octet-stream",
  });
  response.end(readFileSync(file));
}

/* ------------------------------------------------------------- the browser */

const DEBUG_PORT = 9700 + Math.floor(Math.random() * 300);
let chrome = null;
let profile = null;

/* ------------------------------------------------------- the four passages */

// Each is a W3C text-quote selector of the kind the sidebar stores, written
// against the *source* rather than against anything pdf.js produced -- which
// is the point: a person quoting this document quotes what they read, and the
// viewer's job is to make the PDF read the same way.
const CASES = [
  {
    name: "a sentence broken across the page break",
    selector: {
      exact:
        "which is precisely the case a text-quote anchor has to re-anchor across, since pdf.js will hand the reader two runs of text",
      prefix: "page boundary by TeX, ",
      suffix: " with a gap",
    },
    spansPages: true,
  },
  {
    name: "a quotation across the hyphenated line end",
    selector: {
      exact: "because incomprehensibility is not a word that fits in a column",
      prefix: "next line, ",
      suffix: ". That hyphen",
    },
    spansLines: true,
  },
  {
    name: "a quotation containing the fi ligature",
    selector: {
      exact: "efficient",
      prefix: "The word ",
      suffix: " carries an",
    },
  },
  {
    name: "a quotation inside the footnote",
    selector: {
      exact: "A footnote, so the anchoring has a text node that is nowhere near its mark on the page.",
      prefix: "vanish.",
      suffix: "",
    },
    inFootnote: true,
  },
];

/* ------------------------------------------------------------------ the run */

async function run() {
  profile = mkdtempSync(join(tmpdir(), "librepaper-viewer-browser-"));
  chrome = await browser("chromium", profile, DEBUG_PORT);
  const tab = {
    send: (method, params = {}) => chrome.command(method, params),
    eval: (expression) => chrome.evaluate(`(async () => { ${expression} })()`),
  };
  await tab.send("Runtime.enable");
  await tab.send("Log.enable");
  await tab.send("Page.enable");
  await tab.send("Page.navigate", { url: `${BASE}/harness.html` });
  for (let tries = 0; tries < 200; tries++) {
    if (await tab.eval("return Boolean(window.ready && window.doc()?.body?.textContent.trim())")) break;
    await wait(100);
  }

  /* --- nothing until a message arrives ---------------------------------- */

  const empty = await tab.eval(`
    return { note: window.doc().body.textContent.trim(), canvases: window.doc().querySelectorAll("canvas").length };
  `);
  check(
    "a viewer with no message shows 'nothing to show yet' and no pages",
    /nothing to show yet/i.test(empty.note) && empty.canvases === 0,
    JSON.stringify(empty),
  );

  /* --- the article, drawn ------------------------------------------------ */

  await tab.eval(`await window.sendPdf("/pdf/article", 1);`);
  const articlePages = await visitPages(tab, 1);
  await settle(tab);

  // `VIEWER_DUMP=<path>` writes the joined text out. Not part of any check:
  // it is how the representation below was arrived at, and how the next
  // person will argue with it.
  if (process.env.VIEWER_DUMP) {
    writeFileSync(process.env.VIEWER_DUMP, await tab.eval("return window.text()"));
  }

  const drawn = await tab.eval(`
    return {
      published: window.text().length,
      viewerPages: frame.contentWindow.librepaperViewer?.pages ?? 0,
    };
  `);
  check(
    "the article draws 3 pages",
    articlePages.length === 3 && articlePages.every((page) => page.inked),
    JSON.stringify(articlePages),
  );
  check(
    "every page has a text layer with spans in it",
    articlePages.length === 3 && articlePages.every((page) => page.spans > 0),
    JSON.stringify(articlePages),
  );
  check(
    "the agent republished the pages as one text",
    drawn.published > 1500,
    `${drawn.published} characters`,
  );
  check(
    "the viewer reports its page count for the caret lock to use",
    drawn.viewerPages === 3,
    String(drawn.viewerPages),
  );

  /* --- the joined text reads as prose ------------------------------------ */

  const prose = await tab.eval(`
    const text = window.text();
    return {
      sentence: text.includes("This sentence begins on one page and, because of the vertical space above it"),
      hyphenated: text.includes("incomprehensibility"),
      ligature: text.includes("efficient") && !/[\\uFB00-\\uFB06]/.test(text),
      sample: text.slice(text.indexOf("Literate programming"), text.indexOf("Literate programming") + 120),
    };
  `);
  check(
    "the sentence across the page break is one run of words in the joined text",
    prose.sentence,
    prose.sample,
  );
  check(
    "the hyphenated line end joins into one word",
    prose.hyphenated,
    prose.hyphenated ? "" : "the word is still split at its hyphen",
  );
  check(
    "the fi ligature reads as two letters and no U+FB01 survives",
    prose.ligature,
    prose.ligature ? "" : "a ligature code point reached the joined text",
  );

  /* --- the four passages, anchored --------------------------------------- */

  let misses = 0;
  for (const one of CASES) {
    const found = await tab.eval(`
      const selector = ${JSON.stringify(one.selector)};
      const at = window.anchor(selector);
      if (!at) return { ok: false };
      const viewer = frame.contentWindow.librepaperViewer;
      window.paint([{ id: "case", start: at.start, end: at.end, motivation: "commenting" }]);
      await new Promise((r) => setTimeout(r, 120));
      // A mark inside a run separator is at the page's origin, zero-sized
      // and clipped, so it says nothing about where the passage sits; only
      // the marks over real runs do.
      const marks = [...window.doc().querySelectorAll("mark[data-librepaper]")].filter(
        (m) => !m.closest("span.gap"),
      );
      const tops = [...new Set(marks.map((m) => Math.round(m.getBoundingClientRect().top)))];
      const pageOf = (offset) => viewer.pageForOffset(offset);
      const bottoms = marks.map((m) => m.closest(".page")?.getBoundingClientRect());
      return {
        ok: true,
        start: at.start,
        end: at.end,
        startPage: pageOf(at.start),
        endPage: pageOf(at.end - 1),
        marks: marks.length,
        lines: tops.length,
        // Where the marks sit down the page, as a fraction of its height:
        // a footnote is at the foot, and nothing in the body is.
        depth: marks.map((m, i) =>
          bottoms[i] ? (m.getBoundingClientRect().top - bottoms[i].top) / bottoms[i].height : 0,
        ),
        text: window.text().slice(at.start, at.end),
      };
    `);
    if (!found.ok) misses += 1;
    check(`${one.name}: anchors`, found.ok, found.ok ? "" : "anchorOne found nothing");
    if (!found.ok) continue;
    check(
      `${one.name}: the passage is painted`,
      found.marks > 0,
      `${found.marks} mark(s) over ${found.lines} line(s)`,
    );
    if (one.spansPages) {
      check(
        `${one.name}: it really crosses a page boundary`,
        found.endPage > found.startPage,
        `pages ${found.startPage}..${found.endPage}`,
      );
    }
    if (one.spansLines) {
      check(
        `${one.name}: the mark touches the spans on both lines`,
        found.lines >= 2,
        `${found.lines} distinct line(s)`,
      );
    }
    if (one.inFootnote) {
      check(
        `${one.name}: it lands in the footnote at the foot of the page, not in the body`,
        found.depth.every((d) => d > 0.75),
        found.depth.map((d) => d.toFixed(2)).join(" "),
      );
    }
  }
  const rate = ((misses / CASES.length) * 100).toFixed(0);
  console.log(`viewer: anchoring miss rate ${rate}% (${misses} of ${CASES.length} passages)`);
  check("no passage of the four is orphaned", misses === 0, `${rate}% missed`);

  /* --- a selection, as the sidebar receives it --------------------------- */

  const selected = await tab.eval(`
    const doc = window.doc();
    const spans = [...doc.querySelectorAll(".page[data-page='1'] .textLayer span:not(.gap)")]
      .filter((s) => s.textContent.trim().length > 1);
    // Two spans with something between them, so the quote has to be cut from
    // the joined text rather than from either node.
    const first = spans[3];
    const last = spans[6];
    const range = doc.createRange();
    range.setStart(first.firstChild, 0);
    range.setEnd(last.firstChild, last.firstChild.data.length);
    const selection = frame.contentWindow.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    doc.dispatchEvent(new Event("selectionchange"));
    window.seen.selection.length = 0;
    doc.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 300));
    return window.seen.selection.at(-1);
  `);
  check(
    "a selection across two spans becomes a text-quote selector",
    selected && typeof selected.exact === "string" && selected.exact.length > 0,
    JSON.stringify(selected).slice(0, 160),
  );
  if (selected?.exact) {
    check(
      "its exact text is the visible words, with one whitespace between them",
      !/\s\s/.test(selected.exact) && !/^\s|\s$/.test(selected.exact),
      JSON.stringify(selected.exact),
    );
    const round = await tab.eval(`
      return Boolean(window.anchor(${JSON.stringify(selected)}));
    `);
    check("and the selector it produced anchors back into the same text", round, "");
  }

  /* --- a second PDF replaces the pages and the table ---------------------- */

  await tab.eval(`await window.sendPdf("/pdf/paper", 2);`);
  const paperPages = await visitPages(tab, 2);
  await settle(tab);
  const second = await tab.eval(`
    const text = window.text();
    return {
      viewerPages: frame.contentWindow.librepaperViewer?.pages ?? 0,
      hasPaperTitle: /An\\s+Ordinary\\s+Paper/.test(text),
      stillArticle: text.includes("incomprehensibility"),
      anchors: Boolean(window.anchor({ exact: "incomprehensibility", prefix: "", suffix: "" })),
    };
  `);
  check(
    "a second preview replaces the pages",
    paperPages.length === 4 && paperPages.every((page) => page.inked && page.spans > 0),
    JSON.stringify(paperPages),
  );
  check(
    "and replaces the table: the first document's words are gone",
    second.hasPaperTitle && !second.stillArticle && !second.anchors,
    JSON.stringify(second),
  );
  check(
    "and the page index follows it",
    second.viewerPages === 4,
    String(second.viewerPages),
  );

  /* --- a long document: the pages in view first --------------------------- */

  await tab.eval(`await window.sendPdf("/pdf/long", 7);`);
  const atDrawn = await waitForDrawn(tab, 7);
  check(
    "the viewer reports drawn with the first page inked and later pages still blank",
    atDrawn.total === 150 && atDrawn.first && atDrawn.distant === 0 && atDrawn.inked < atDrawn.total,
    JSON.stringify(atDrawn),
  );
  const rastered = await tab.eval(`
    await frame.contentWindow.librepaperViewer.rastered;
    return window.pageState();
  `);
  check("and only the pages near the viewport are drawn once the lazy build settles", rastered.total === 150 && rastered.first && rastered.distant === 0 && rastered.inked < 150, JSON.stringify(rastered));

  /* --- a resize while a paint runs still reports the delivery drawn ------- */

  // The resize redraw supersedes the paint of the delivery, so it is the
  // redraw that has to say which delivery is on screen.
  const drawnAfterResize = await tab.eval(`
    window.lastDrawn = 0;
    addEventListener("message", (event) => {
      if (event.data?.librepaper === true && event.data.type === "viewer-drawn") window.lastDrawn = event.data.frameGeneration;
    });
    await window.sendPdf("/pdf/article", 8);
    frame.style.width = "700px";
    for (let tries = 0; tries < 100 && window.lastDrawn !== 8; tries++) await new Promise((r) => setTimeout(r, 100));
    frame.style.width = "900px";
    return window.lastDrawn;
  `);
  check("a resize during the paint still reports the delivery drawn", drawnAfterResize === 8, String(drawnAfterResize));
}

async function waitForDrawn(tab, generation) {
  for (let tries = 0; tries < 200; tries++) {
    const state = await tab.eval("return window.atDrawn");
    if (state?.generation === generation) return state;
    await wait(100);
  }
  throw new Error(`The viewer did not report delivery ${generation} drawn`);
}

// Bring every page into view so its lazy canvas and text layer can mount.
async function visitPages(tab, generation) {
  const { total } = await waitForDrawn(tab, generation);
  const pages = [];
  try {
    for (let index = 0; index < total; index++) {
      const selector = JSON.stringify(`.page[data-page='${index + 1}']`);
      await tab.eval(`window.doc().querySelector(${selector}).scrollIntoView({ block: "start" });`);
      let state;
      for (let tries = 0; tries < 100; tries++) {
        state = await tab.eval(`
          const page = window.doc().querySelector(${selector});
          const rect = page.getBoundingClientRect();
          const visible = rect.bottom > 0 && rect.top < frame.contentWindow.innerHeight;
          return {
            inked: visible && window.hasInk(page.querySelector("canvas")),
            spans: visible ? page.querySelectorAll(".textLayer span:not(.gap)").length : 0,
          };
        `);
        if (state.inked && state.spans > 0) break;
        await wait(100);
      }
      pages.push(state);
    }
  } finally {
    await tab.eval("frame.contentWindow.scrollTo(0, 0);");
  }
  return pages;
}

/// Wait for the agent's republish. It debounces its observer by 250 ms, and a
/// render of several pages trips it more than once, so this waits for the
/// published text to stop growing rather than for a fixed delay.
async function settle(tab) {
  let last = -1;
  for (let tries = 0; tries < 100; tries++) {
    await wait(150);
    const now = await tab.eval("return window.text().length");
    if (now > 0 && now === last) return;
    last = now;
  }
}

server.listen(PORT);
try {
  await run();
} catch (error) {
  check("the viewer check ran", false, String(error).slice(0, 500));
} finally {
  await chrome?.close();
  if (profile) removeTemporary(profile);
  server.close();
  await wait(200);
}

for (const { what, ok, detail } of results) {
  console.log(`viewer: ${ok ? "ok  " : "FAIL"}  ${what}${detail ? ` -- ${detail}` : ""}`);
}
if (failures) {
  console.error(`viewer: ${failures} of ${results.length} checks failed`);
  process.exit(1);
}
console.log(`viewer: ${results.length} checks passed in a real browser`);
