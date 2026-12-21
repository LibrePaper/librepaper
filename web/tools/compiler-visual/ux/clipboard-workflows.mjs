import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const placeholder = "Replace this";
const archive = "Archive stays intact.";
const url = "https://example.org/field-guide";
const bold = "strong,b,.ltx_font_bold";
const italic = "em,i,.ltx_font_italic,.ltx_font_italics";

async function paste(env, data) {
  const handled = await env.paper.evaluate((element, data) => {
    const clipboardData = new DataTransfer();
    for (const [mime, value] of Object.entries(data)) clipboardData.setData(mime, value);
    return !element.dispatchEvent(new ClipboardEvent("paste", {
      bubbles: true, cancelable: true, clipboardData,
    }));
  }, data);
  assert.ok(handled, "Visual must handle the clipboard event");
}

const rich = (html, plain) => ({
  "text/html": html,
  ...(plain === undefined ? {} : { "text/plain": plain }),
});

function show(pane, value) {
  return pane.getByText(value, { exact: true }).first().waitFor({ timeout: 6000 });
}

async function marked(pane, text, ...selectors) {
  const span = pane.getByText(text, { exact: true }).first();
  await span.waitFor({ timeout: 6000 });
  const visible = await span.evaluate((element, selectors) =>
    selectors.every(selector => element.closest(selector) || element.querySelector(selector)), selectors);
  assert.ok(visible, "Expected formatting for " + text);
}

const cases = [];
for (const format of ["markdown", "quarto", "typst", "latex", "html"]) {
  const html = format === "html", tex = format === "latex", typ = format === "typst";
  const p = text => html ? "<p>" + text + "</p>" : text;
  const b = value => html ? "<strong>" + value + "</strong>" : tex ? "\\textbf{" + value + "}"
    : typ ? "#strong[" + value + "]" : "**" + value + "**";
  const i = value => html ? "<em>" + value + "</em>" : tex ? "\\emph{" + value + "}"
    : typ ? "#emph[" + value + "]" : "_" + value + "_";
  const link = html ? '<a href="' + url + '">Field guide</a>'
    : tex ? "\\href{" + url + "}{Field guide}" : typ ? '#link("' + url + '")[Field guide]'
      : "[Field guide](<" + url + ">)";
  const heading = html ? "<h2>Survey notes</h2>" : tex ? "\\subsection{Survey notes}"
    : typ ? "== Survey notes" : "## Survey notes";
  const list = html ? "<ul>\n<li>Check tide</li>\n<li>Log wind</li>\n</ul>"
    : tex ? "\\begin{itemize}\n\\item Check tide\n\\item Log wind\n\\end{itemize}"
      : "- Check tide\n- Log wind";
  const table = html ? "<table>\n<tbody>\n<tr><td>Area</td><td>Count</td></tr>\n<tr><td>North</td><td>7</td></tr>\n</tbody>\n</table>"
    : tex ? "\\begin{tabular}{ll}\nArea & Count \\\\\nNorth & 7\n\\end{tabular}"
      : typ ? "#table(columns: 2,\n[Area], [Count],\n[North], [7],\n)"
        : "| Area | Count |\n| --- | --- |\n| North | 7 |";

  function add(id, data, replacement, check, afterPaste) {
    const finish = source => source + (html ? "" : "\n\n") + p(archive);
    cases.push({
      id: "journey-clipboard-" + id,
      format,
      body: finish(p(placeholder)),
      expected: finish(replacement),
      async run(env) {
        await env.select(placeholder, placeholder.length, 0);
        await paste(env, data);
        await afterPaste?.(env);
      },
      async check(env) {
        await show(env.paper, archive);
        await env.paper.getByText(placeholder, { exact: true }).waitFor({ state: "detached" });
        await check(env);
      },
    });
  }

  const text = value => async ({ paper }) => show(paper, value);
  add("google-docs", rich('<b id="docs-internal-guid-test" style="font-weight:normal"><span style="font-weight:700;font-style:italic">Coastal survey</span></b>', "Coastal survey"),
    p(b(i("Coastal survey"))), ({ paper }) => marked(paper, "Coastal survey", bold, italic));
  add("word", rich('<p class="MsoNormal"><span style="mso-bidi-font-weight:normal"><b>Wind register</b></span><o:p></o:p></p>', "Wind register"),
    p(b("Wind register")), ({ paper }) => marked(paper, "Wind register", bold));
  add("link", rich('<a href="' + url + '">Field guide</a>', "Field guide"),
    p(link), async ({ preview }) => {
      await preview.locator('a[href="' + url + '"]').filter({ hasText: "Field guide" }).waitFor({ timeout: 6000 });
    });
  add("rtf-only", { "text/rtf": String.raw`{\rtf1\ansi \b Harbour\b0}` },
    p(b("Harbour")), ({ paper }) => marked(paper, "Harbour", bold));
  add("rtf-fallback", { "text/rtf": "{broken", "text/plain": "Harbour log" },
    p("Harbour log"), text("Harbour log"));
  add("html-only", rich("<em>Survey copy</em>"), p(process.env.UX_Q2 !== "1" && format === "quarto" ? "*Survey copy*" : i("Survey copy")),
    ({ paper }) => marked(paper, "Survey copy", italic));
  add("mismatched-text", rich("<strong>Superseded</strong>", "Approved"),
    p("Approved"), async ({ paper }) => {
      await show(paper, "Approved");
      assert.equal(await paper.getByText("Superseded", { exact: true }).count(), 0);
    });
  add("dangerous-html", rich('<a href="javascript:alert(1)" onclick="alert(1)">Safe label</a><script>alert(1)</script>', "Safe label"),
    p("Safe label"), async ({ paper }) => {
      await show(paper, "Safe label");
      assert.equal(await paper.locator('script,[onclick],a[href^="javascript:"]').count(), 0);
    });
  add("hidden-content", rich('<b>Visible log</b><span hidden>Hidden note</span><span style="display:none">Private note</span>', "Visible log"),
    p(b("Visible log")), async ({ paper }) => {
      await marked(paper, "Visible log", bold);
      assert.doesNotMatch(await paper.textContent(), /Hidden note|Private note/);
    });
  const checkGrid = async ({ paper }) => {
    const cells = paper.locator("table").first().locator("th,td");
    await cells.nth(3).waitFor();
    assert.deepEqual((await cells.allTextContents()).map(value => value.trim()), ["Area", "Count", "North", "7"]);
  };
  add("html-table", rich('<table><tr><th>Area</th><th>Count</th></tr><tr><td>North</td><td>7</td></tr></table>', "Area\tCount\nNorth\t7"),
    table, checkGrid);
  add("tsv", { "text/plain": "Area\tCount\nNorth\t7" }, table, checkGrid);
  add("list", rich("<ul><li>Check tide</li><li>Log wind</li></ul>", "Check tide\nLog wind"),
    list, async ({ paper, preview }) => {
      for (const [pane, selector] of [[paper, format === "quarto" ? 'p[data-kind="item"],li' : "li"], [preview, "li"]]) {
        const items = pane.locator(selector);
        await items.filter({ hasText: "Log wind" }).first().waitFor({ timeout: 6000 });
        assert.deepEqual((await items.allTextContents()).map(value => value.trim().replace(/^•\s*/, "")), ["Check tide", "Log wind"]);
      }
    });
  add("heading", rich("<h2>Survey notes</h2>", "Survey notes"),
    heading, async ({ preview }) => {
      await preview.locator("h2,h3").filter({ hasText: "Survey notes" }).first().waitFor({ timeout: 6000 });
    });
  add("undo-redo", rich("<strong>Revised log</strong>", "Revised log"),
    p(b("Revised log")), ({ paper }) => marked(paper, "Revised log", bold), async env => {
      await marked(env.paper, "Revised log", bold);
      await env.key("Control+z");
      await show(env.paper, placeholder);
      await env.key("Control+Shift+z");
      await marked(env.paper, "Revised log", bold);
    });
  add("continue-typing", rich("Updated <strong>field</strong> log", "Updated field log"),
    p("Updated " + b("field") + " log today."), async ({ paper }) => {
      await marked(paper, "field", bold);
      assert.match(await paper.textContent(), /Updated field log today\./);
    }, async env => {
      await marked(env.paper, "field", bold);
      await env.page.keyboard.insertText(" today.");
    });
  add("plain-fallback", { "text/plain": "Résumé 🌊" }, p("Résumé 🌊"), text("Résumé 🌊"));

  const separator = html ? "" : "\n\n";
  const archiveSource = separator + p(archive);
  const destination = "The pending report.";
  const report = rich("<strong>verified</strong>", "verified");
  cases.push({
    id: "journey-clipboard-inline",
    format,
    body: p(destination) + archiveSource,
    expected: p("The " + b("verified") + " report.") + archiveSource,
    async run(env) {
      await env.select("pending");
      await paste(env, report);
    },
    async check({ paper }) {
      await marked(paper, "verified", bold);
      assert.match(await paper.textContent(), /The verified report\./);
      await show(paper, archive);
    },
  });

  cases.push({
    id: "journey-clipboard-plain-override",
    format,
    body: p(destination) + archiveSource,
    expected: p("The verified report.") + archiveSource,
    async run(env) {
      await env.select("pending");
      const handled = await env.paper.evaluate((element, data) => {
        const keys = { key: "V", code: "KeyV", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true };
        const clipboardData = new DataTransfer();
        for (const [mime, value] of Object.entries(data)) clipboardData.setData(mime, value);
        element.dispatchEvent(new KeyboardEvent("keydown", keys));
        try {
          return !element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
        } finally {
          element.dispatchEvent(new KeyboardEvent("keyup", keys));
        }
      }, report);
      assert.ok(handled, "Visual must handle paste as plain text");
    },
    async check({ paper }) {
      await show(paper, "The verified report.");
      assert.equal(await paper.locator(bold).filter({ hasText: "verified" }).count(), 0);
      await show(paper, archive);
    },
  });

  cases.push({
    id: "journey-clipboard-blank-paragraph",
    format,
    body: p("Report follows.") + archiveSource,
    expected: p("Report follows.") + separator + p(b("verified")) + archiveSource,
    async run(env) {
      const intro = "Report follows.";
      await env.select(intro, intro.length, intro.length);
      await env.key("Enter");
      await paste(env, report);
    },
    async check({ paper }) {
      await show(paper, "Report follows.");
      await marked(paper, "verified", bold);
      await show(paper, archive);
    },
  });
}

const capturedProse = [
  "Tidewater grant application",
  "Lead investigator",
  "Describe the problem in two or three sentences",
  "Tidewater is a tool that maps river sediment",
  "sediment maps can be cheap",
  "The full data policy is at",
  "The budget request is",
  "Column names use",
  "partners will review the design",
  "the team’s plan has been checked by two outside readers",
  "Items 1-3 are the technical core",
  "Be specific about what the money buys",
  "Funding pays for three kinds of work",
  "Sediment records where the river has been",
  "A sample analysis script looks like this",
  "Thank you for reading. We look forward to hearing from you.",
];

function containsInOrder(text, snippets) {
  let cursor = 0;
  for (const snippet of snippets) {
    const index = text.indexOf(snippet, cursor);
    if (index < 0) return false;
    cursor = index + snippet.length;
  }
  return true;
}

const nativeSyntax = {
  markdown: [/\*\*main claim\*\*/, /^\| Site \| Depth \(m\) \| Sample \|$/m],
  quarto: [/\*\*main claim\*\*/, /^\| Site \| Depth \(m\) \| Sample \|$/m],
  typst: [/#strong\[main claim\]/, /#table\(columns: 3,/],
  latex: [/\\textbf\{main claim\}/, /\\begin\{tabular\}\{lll\}/],
  html: [/<strong>main claim<\/strong>/, /<table>/],
};

for (const fixture of ["google-docs-chrome", "libreoffice-writer"]) {
  const read = extension => readFileSync(new URL(
    "../../../tests/fixtures/paste/captured/" + fixture + "." + extension,
    import.meta.url,
  ), "utf8");
  const data = rich(read("html"), read("txt"));

  for (const [format, [nativeBold, nativeTable]] of Object.entries(nativeSyntax)) {
    const html = format === "html";
    const body = html ? "<p>" + placeholder + "</p><p>" + archive + "</p>" : placeholder + "\n\n" + archive;
    const opening = {
      html: "<!doctype html><html><body><p>Start sentinel.</p>",
      quarto: "---\ntitle: Trial\nformat: html\n---\n\nStart sentinel.\n\n",
      latex: "\\documentclass{article}\n\\usepackage{hyperref}\n\\begin{document}\nStart sentinel.\n\n",
    }[format] ?? "Start sentinel.\n\n";
    const closing = html ? "<p>" + archive + "</p><p>End sentinel.</p></body></html>\n"
      : "\n\n" + archive + "\n\nEnd sentinel.\n" + (format === "latex" ? "\\end{document}\n" : "");

    cases.push({
      id: "journey-clipboard-captured-" + fixture,
      format,
      body,
      expected(source) {
        if (typeof source !== "string" || !source.startsWith(opening) || !source.endsWith(closing)) return false;
        const inserted = source.slice(opening.length, source.length - closing.length);
        return containsInOrder(inserted, capturedProse) &&
          containsInOrder(inserted, ["Lower Tidewater", "4.5", "Silt", "Mill Creek", "2.0", "Sand"]) &&
          nativeBold.test(inserted) && nativeTable.test(inserted) &&
          !/<style\b|\bstyle\s*=|\bMsoNormal\b|docs-internal-guid|Replace this/i.test(inserted);
      },
      async run(env) {
        await env.select(placeholder, placeholder.length, 0);
        await paste(env, data);
      },
      async check({ paper, preview }) {
        for (const [pane, scope] of [[paper, paper], [preview, preview.locator("body")]]) {
          await pane.getByText(capturedProse.at(-1), { exact: true }).first().waitFor({ timeout: 20000 });
          const domText = (await scope.textContent()).replace(/\s+/g, " ");
          for (const snippet of ["Start sentinel.", ...capturedProse, archive, "End sentinel."]) {
            assert.ok(domText.includes(snippet), "Missing rendered text: " + snippet);
          }
          assert.doesNotMatch(domText, /Replace this/);
          await marked(pane, "main claim", bold);
          const cells = pane.locator("table").filter({ hasText: "Lower Tidewater" }).first().locator("th,td");
          const contents = (await cells.allTextContents()).map(value => value.trim());
          assert.deepEqual(contents, ["Site", "Depth (m)", "Sample", "Lower Tidewater", "4.5", "Silt", "Mill Creek", "2.0", "Sand"]);
        }
      },
    });
  }
}

export default cases;
