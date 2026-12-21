import assert from "node:assert/strict";

const cases = [];
const paragraphs = [
  ["double-space", "  "],
  ["single-space", " "],
];
const selections = [
  ["whole", "Blah blah OK?"],
  ["inside", "blah"],
  ["partial", "la"],
  ["cross-left", "ah bl"],
  ["cross-right", "ah O"],
];
const visible = "Blah blah OK?";
const initialBold = visible.indexOf("blah");

function normalizeSpace(text) {
  return text.replace(/\s+/g, " ");
}

for (const [spacing, spaces] of paragraphs) {
  for (const [selection, selected] of selections) {
    const from = visible.indexOf(selected, selection === "partial" ? initialBold : 0);
    const through = from + selected.length;
    for (const [buttonLabel, tag] of [["Bold", "strong"], ["Italic", "em"]]) {
      const removeBold = tag === "strong" && from >= initialBold && through <= initialBold + 4;
      const wanted = Array.from(visible, (ch, index) => {
        const wasBold = index >= initialBold && index < initialBold + 4;
        const inSelection = index >= from && index < through;
        const bold = tag === "strong" && inSelection ? !removeBold : wasBold;
        return [ch, bold, tag === "em" && inSelection];
      }).filter(([ch]) => ch !== " ");

      cases.push({
        id: `marks-typst-${spacing}-${selection}-${buttonLabel.toLowerCase()}`,
        format: "typst",
        body: "Blah *blah*" + spaces + "OK?",
        expected(source) {
          if (source === "Start sentinel.\n\nBlah *blah*" + spaces + "OK?\n\nEnd sentinel.\n") return false;
          // Accept both Typst delimiters and native strong/emph content blocks.
          // Keep every plain character, including the original space bytes.
          const plain = source.replace(/#(?:strong|emph)\[|[\]*_]/g, "");
          return plain === "Start sentinel.\n\nBlah blah" + spaces + "OK?\n\nEnd sentinel.\n";
        },
        async run({ paper, select, button }) {
          const paragraph = paper.locator("p").filter({ hasText: /^Blah/ });
          const raw = await paragraph.textContent();
          assert.equal(normalizeSpace(raw), visible);
          // Chromium can collapse spaces visually while the text nodes still
          // contain the original run. Find offsets in those actual nodes.
          const offsets = Array.from(raw.matchAll(/\s+|\S/g), match => match.index);
          offsets.push(raw.length);
          await select(raw, offsets[from], offsets[through]);
          await button(buttonLabel);
        },
        async check({ paper }) {
          const paragraph = paper.locator("p").filter({ hasText: /^Blah/ });
          const observed = await paragraph.evaluate(el => {
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            const marks = [];
            for (let node; (node = walker.nextNode());) {
              const bold = !!node.parentElement.closest("strong, b");
              const italic = !!node.parentElement.closest("em, i");
              for (const ch of node.data) {
                if (!/\s/.test(ch)) marks.push([ch, bold, italic]);
              }
            }
            return { text: el.textContent, marks };
          });
          assert.equal(normalizeSpace(observed.text), visible);
          assert.deepEqual(observed.marks, wanted);
        },
      });
    }
  }
}

for (const [spacing, spaces] of paragraphs) {
  for (const [first, second, outerTag, boldOutside] of [
    ["Italic", "Bold", "em, i", false],
    ["Bold", "Italic", "strong, b", true],
  ]) {
    cases.push({
      id: `marks-typst-${spacing}-whole-${first.toLowerCase()}-then-inner-${second.toLowerCase()}`,
      format: "typst",
      body: "Blah *blah*" + spaces + "OK?",
      expected(source) {
        const hasBold = /\*|#strong\[/.test(source);
        const hasItalic = /_|#emph\[/.test(source);
        if (hasBold !== boldOutside || !hasItalic) return false;
        return source.replace(/#(?:strong|emph)\[|[\]*_]/g, "") ===
          "Start sentinel.\n\nBlah blah" + spaces + "OK?\n\nEnd sentinel.\n";
      },
      async run({ paper, select, button }) {
        const paragraph = paper.locator("p").filter({ hasText: /^Blah/ });
        const raw = await paragraph.textContent();
        assert.equal(normalizeSpace(raw), visible);
        await select(raw);
        await button(first);
        await paragraph.locator(outerTag).filter({ hasText: "OK?" }).first().waitFor();
        await select("blah");
        await button(second);
      },
      async check({ paper }) {
        const paragraph = paper.locator("p").filter({ hasText: /^Blah/ });
        const observed = await paragraph.evaluate(el => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          const marks = [];
          for (let node; (node = walker.nextNode());) {
            const bold = !!node.parentElement.closest("strong, b");
            const italic = !!node.parentElement.closest("em, i");
            for (const ch of node.data) {
              if (!/\s/.test(ch)) marks.push([ch, bold, italic]);
            }
          }
          return { text: el.textContent, marks };
        });
        const wanted = Array.from(visible, (ch, index) => {
          const inWord = index >= initialBold && index < initialBold + 4;
          return [ch, boldOutside, !boldOutside || inWord];
        }).filter(([ch]) => ch !== " ");
        assert.equal(normalizeSpace(observed.text), visible);
        assert.deepEqual(observed.marks, wanted);
      },
    });
  }
}

export default cases;
