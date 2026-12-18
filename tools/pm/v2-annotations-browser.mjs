import assert from "node:assert/strict";

const image = "images/chart.svg";
const pipes = "| Left | Right |\n| --- | --- |\n| Cell one | Cell two |";
const markdown = { open: "**", close: "**", object: "@smith2020", escape: "\\*", shown: "*", hidden: "<!-- secret note -->",
  block: "```text\nkept block\n```", figure: `![A clear caption](${image})`, table: pipes };
const formats = {
  latex: { open: "\\textbf{", close: "}", object: "\\cite{smith2020}", escape: "\\%", shown: "%", hidden: "% secret note",
    block: "\\begin{verbatim}\nkept block\n\\end{verbatim}",
    figure: `\\begin{figure}[ht]\n\\centering\n\\includegraphics{${image}}\n\\caption{A clear caption}\n\\end{figure}`,
    table: "\\begin{tabular}{ll}\nLeft & Right \\\\\nCell one & Cell two \\\\\n\\end{tabular}" },
  typst: { open: "*", close: "*", object: "@smith2020", escape: "\\#", shown: "#", hidden: "// secret note",
    block: "```text\nkept block\n```", figure: `#figure(image("${image}"), caption: [A clear caption])`,
    table: "#table(columns: 2, [Left], [Right], [Cell one], [Cell two])" },
  markdown, quarto: markdown,
};

/** Real app pane: comments, author highlights and annotation verbs stay on V2. */
export async function checkV2Annotations(page) {
  const originalUrl = await page.evaluate(() => {
    const before = location.href, url = new URL(before);
    url.searchParams.set("visual", "v2");
    history.replaceState(null, "", url);
    return before;
  });
  const root = page.locator(".pmv2-content"), tools = page.locator(".pm-app-annotation-tools");
  const active = async label => {
    assert.equal(await root.count(), 1, `${label}: V2 stays active`);
    assert.equal(await page.evaluate(() => Boolean(document.querySelector(".pm-paper")?.pmV2)), true, label);
  };
  const sourceIs = async (expected, label) => {
    await page.waitForFunction(value => window.currentText() === value &&
      document.querySelector(".pm-paper")?.pmV2?.getSnapshot().source === value, expected);
    await active(label);
  };
  const select = (from, to = from) => page.evaluate(({ from, to }) =>
    window.editorComponent().selectIn(window.activeFile(), from, to), { from, to });
  const comment = marks => page.evaluate(marks => window.editorComponent().setCommentMarks(
    marks.map(mark => ({ highlight: false, color: null, selected: false, ...mark, file: window.activeFile() }))), marks);
  /** Visible text under one comment; a protected object counts as one U+FFFC. */
  const covered = id => page.evaluate(id => [...document.querySelectorAll(`.pmv2-content [data-review-comment="${id}"]`)]
    .map(node => node.classList.contains("pmv2-opaque") ? "\ufffc" : node.textContent).join(""), id);
  const covers = async (id, expected, label) => {
    let actual;
    for (let attempt = 0; attempt < 40; attempt++) {
      actual = await covered(id);
      if (actual === expected) break;
      await page.waitForTimeout(25);
    }
    assert.equal(actual, expected, label);
    await active(label);
  };
  const events = () => page.evaluate(() => window.v2AnnotationEvents.splice(0));
  const verb = async (index, name, [from, to], label) => {
    await tools.waitFor({ state: "visible" });
    await events();
    await tools.locator("button").nth(index).click();
    const file = await page.evaluate(() => window.activeFile());
    assert.deepEqual(await events(), [[name, { file, from, to }]], label);
    await active(label);
    assert.equal(await tools.count(), 0, `${label}: ${name} dismisses the toolbar`);
  };

  try {
    for (const [format, spec] of Object.entries(formats)) {
      const bold = `${spec.open}bold phrase${spec.close}`;
      const source = ["Lead text.", `Alpha ${bold} then ${spec.object} and 5${spec.escape} end.`, "Second passage stays.",
        `Closing ${spec.object}`, spec.block, spec.figure, spec.table, spec.hidden, "Tail text."].join("\n\n");
      const span = (first, last = first) => {
        const from = source.indexOf(first);
        return [from, source.indexOf(last, from) + last.length];
      };
      await page.evaluate(async ({ format, source }) => {
        window.v2AnnotationEvents = [];
        await window.mountCustomPaper(format, source, "default", {
          annotating: true, oncomment: id => window.v2AnnotationEvents.push(["comment", id]),
          onannotate: (which, selection) => window.v2AnnotationEvents.push([which, selection]),
        });
      }, { format, source });
      await root.waitFor({ state: "visible" });
      await sourceIs(source, `${format}: annotating`);
      assert.equal(await tools.count(), 0, `${format}: no toolbar for a caret`);

      // Each new selection brings the toolbar back and each verb receives the exact native range.
      const closing = source.lastIndexOf(spec.object, source.indexOf(spec.block));
      for (const [name, range] of [
        ["plain text", span("passage")],
        ["an exact bold phrase", span("bold phrase")],
        ["part of a bold phrase", span("phrase")],
        ["text across formatting", span("Alpha", "then")],
        ["an exact escape", span(spec.escape)],
        ["an exact object", span(spec.object)],
        ["text up to an object", [source.indexOf("then"), source.indexOf(spec.object) + spec.object.length]],
        ["an object ending its paragraph", [closing, closing + spec.object.length]],
        ["two paragraphs", span("end.", "Second")],
        ["a caption word", span("clear")],
        ["a table cell", span("Cell two")],
      ]) for (const backward of [false, true]) {
        const label = `${format}: ${name}${backward ? ", backward" : ""}`;
        await select(...(backward ? [...range].reverse() : range));
        await verb(backward ? 1 : 0, backward ? "highlight" : "comment", range, label);
      }
      // The same phrase by keyboard, arriving from the plain text on either side.
      const [boldFrom, boldTo] = span("bold phrase");
      for (const [start, key] of [[source.indexOf(bold), "ArrowRight"], [source.indexOf(bold) + bold.length, "ArrowLeft"]]) {
        await select(start);
        for (let step = 0; step < "bold phrase".length; step++) await page.keyboard.press(`Shift+${key}`);
        await verb(0, "comment", [boldFrom, boldTo], `${format}: bold phrase by ${key}`);
      }
      await select(0);
      await tools.waitFor({ state: "detached" });

      // A highlight covers exactly the visible text of its native range.
      const escapeAt = source.indexOf(spec.escape), objectAt = source.indexOf(spec.object), blockAt = source.indexOf(spec.block);
      for (const [name, [from, to], expected] of [
        ["bold body", span("bold phrase"), "bold phrase"],
        ["whole bold markup", span(bold), "bold phrase"],
        ["across formatting, object and escape", span("Alpha", "end."), `Alpha bold phrase then \ufffc and 5${spec.shown} end.`],
        ["half an escape", [escapeAt + 1, escapeAt + 2], spec.shown],
        ["part of an object", [objectAt + 1, objectAt + 3], "\ufffc"],
        ["several paragraphs", span("end.", "Second"), "end.Second"],
        ["inside a protected block", [blockAt + 2, blockAt + spec.block.length - 2], "\ufffc"],
        ["a caption", span("clear caption"), "clear caption"],
        ["a table cell", span("Cell two"), "Cell two"],
        ["from hidden text into prose", [source.indexOf("secret"), source.indexOf("Tail") + 4], "Tail"],
      ]) {
        const id = name.replaceAll(/\W+/g, "-");
        await comment([{ id, from, to }]);
        await covers(id, expected, `${format}: comment over ${name}`);
      }
      // As in V1, a wholly hidden range draws nothing and keeps its neighbours clean; the side panel still lists it.
      await comment([{ id: "hidden", from: source.indexOf("secret"), to: source.indexOf("secret") + 6 }, { id: "seen", from: 0, to: 4 }]);
      await covers("seen", "Lead", `${format}: visible neighbour`);
      assert.equal(await root.locator('[data-review-comment="hidden"]').count(), 0, `${format}: hidden comment draws nothing`);
      await active(`${format}: hidden comment`);

      // Clicking text selects its comment; a protected object also still opens its source.
      await events();
      await root.locator('[data-review-comment="seen"]').click();
      assert.deepEqual(await events(), [["comment", "seen"]], `${format}: clicked comment`);
      await comment([{ id: "object", from: objectAt, to: objectAt + spec.object.length }]);
      await covers("object", "\ufffc", `${format}: object comment`);
      await events();
      await root.locator('[data-review-comment="object"]').click();
      assert.deepEqual(await events(), [["comment", "object"]], `${format}: clicked object comment`);
      await page.locator('.pmv2-source-overlay [data-pmv2-object="cancel"]').click();

      // Comments and authors survive typing, a remote edit and undo.
      const [from, to] = span("Alpha", "then");
      const kept = "Alpha bold phrase then";
      await page.evaluate(() => window.editorComponent().$set({ authorship: {
        authors: new Map([[window.activePeer(), { name: "Writer", accountId: "writer", firstSeen: new Date(), agent: false }]]), only: null } }));
      await comment([{ id: "kept", from, to, highlight: true, color: "#ffcc00", selected: true }]);
      await covers("kept", kept, `${format}: selected highlight`);
      const first = root.locator('[data-review-comment="kept"]').first();
      assert.equal(await first.evaluate(node => node.style.getPropertyValue("--pm-review-color").trim()), "#ffcc00");
      assert.equal(await first.evaluate(node => node.classList.contains("pm-review-selected")), true);
      await root.locator(".pm-review-author").first().waitFor();
      const authored = () => page.evaluate(() => [...document.querySelectorAll(".pmv2-content p .pm-review-author")].map(node => node.textContent).join(""));
      assert.ok((await authored()).includes("Second passage stays."), `${format}: author highlight`);
      await select(4);
      await page.keyboard.type("XY");
      const typed = source.replace("Lead", "LeadXY");
      await sourceIs(typed, `${format}: typing before the comment`);
      await covers("kept", kept, `${format}: comment after typing`);
      await page.evaluate(() => window.remoteInsert("Remote ", 0));
      await sourceIs("Remote " + typed, `${format}: remote edit`);
      await covers("kept", kept, `${format}: comment after a remote edit`);
      // The author span moves with its text at once, before authorship is computed again.
      const text = await authored();
      assert.ok(text.includes("LeadXY text.") && !text.includes("emote"), `${format}: author highlight after a remote edit: ${text}`);
      await page.keyboard.press("Control+z");
      await page.waitForFunction(() => !window.currentText().includes("XY"));
      await covers("kept", kept, `${format}: comment after undo`);

      await page.evaluate(() => window.editorComponent().$set({ cleanView: true, oncleanview: () => {} }));
      await page.waitForFunction(() => !document.querySelector(".pmv2-content [data-review-comment], .pmv2-content .pm-review-author"));
      await active(`${format}: clean view`);
    }

    // Revealing a comment scrolls to its text without taking the keyboard.
    const long = Array.from({ length: 80 }, (_, index) => `Paragraph ${index} stays.`).join("\n\n");
    await page.evaluate(source => window.mountCustomPaper("markdown", source, "default", { annotating: true }), long);
    await root.waitFor({ state: "visible" });
    const reveal = await page.evaluate(at => {
      document.querySelector(".pm-app-pane").style.height = "320px";
      window.editorComponent().goToIn(window.activeFile(), at, { focus: false });
      const view = document.querySelector(".pm-paper").pmV2.view, box = document.querySelector(".pm-app-scroll").getBoundingClientRect();
      const caret = view.coordsAtPos(view.state.selection.head);
      return { visible: caret.top >= box.top && caret.bottom <= box.bottom, focused: view.hasFocus(),
        before: view.state.selection.$head.parent.textContent };
    }, long.indexOf("Paragraph 70"));
    assert.deepEqual(reveal, { visible: true, focused: false, before: "Paragraph 70 stays." });
  } finally {
    await page.evaluate(url => { delete window.v2AnnotationEvents; history.replaceState(null, "", url); }, originalUrl);
  }
}
