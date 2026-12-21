import { readFileSync } from "node:fs";

const cases = [];
export default cases;

for (const format of ["markdown", "quarto", "typst", "latex", "html"]) {
  const ext = { markdown: "md", quarto: "qmd", typst: "typ", latex: "tex", html: "html" }[format];
  const original = readFileSync(new URL(`../../../../docs/examples/tutorial-${format}/librepaper.${ext}`, import.meta.url), "utf8");
  const add = (id, body, expected, run, check) => cases.push({ id: "fig-" + id, format, body, expected, run, check });
  const editText = (from, to) => async ({ select, type }) => { await select(from); await type(to); };
  const captionFrom = format === "html" ? "A relative image asset in the project." :
    format === "quarto" ? "The LibrePaper icon" : "loaded";
  const captionTo = format === "html" ? "A local image asset in the project." :
    format === "quarto" ? "The project icon" : "linked";
  const captionExpected = original.replace(captionFrom, captionTo);
  add("tutorial-caption", original, captionExpected, editText(captionFrom, captionTo), async ({ paper, preview }) => {
    for (const pane of [paper, preview]) await pane.getByText(captionTo).first().waitFor({ timeout: 9000 });
    if (format === "typst") {
      const image = paper.locator("[data-rich] img").first();
      await image.waitFor({ state: "visible" });
      const ratio = await image.evaluate(img => {
        const column = img.getRootNode().host.parentElement;
        return img.getBoundingClientRect().width / column.getBoundingClientRect().width;
      });
      if (Math.abs(ratio - 0.24) > 0.01) throw Error("Expected 24% figure width, got " + ratio);
    }
    await preview.locator("img").first().waitFor({ state: "attached", timeout: 8000 });
  });
  const duplicate = format === "html"
    ? '\n      <figure><img src="librepaper-icon.png" alt="Second mark"><figcaption>Second project image.</figcaption></figure>\n'
    : format === "latex" ? '\n\\begin{figure}[ht]\n\\centering\n\\includegraphics[width=0.12\\linewidth]{librepaper-icon.png}\n\\caption{Second project image.}\n\\end{figure}\n'
      : format === "typst" ? '\n#figure(image("librepaper-icon.png", width: 12%), caption: [Second project image.])\n'
        : '\n![Second project image](librepaper-icon.png)\n\n*Second project image.*\n';
  const marker = format === "html" ? "      <h2>What HTML adds</h2>" : "Welcome to LibrePaper.";
  const body = original.replace(marker, duplicate + "\n" + marker);
  add("repeated-image-second-caption", body, body.replace("Second project image.", "Second local image."),
    editText("Second project image.", "Second local image."));
  add("prose-after-figure", original, original.replace("Welcome to LibrePaper.", "Greetings to LibrePaper."),
    editText("Welcome", "Greetings"));
  add("heading-after-figure", original, original.replace("Source and preview", "Source and draft"),
    editText("Source and preview", "Source and draft"));
}
