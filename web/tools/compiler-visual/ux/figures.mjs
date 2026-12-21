import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const cases = [];
export default cases;

async function imageBounds(image) {
  await image.waitFor({ state: "visible", timeout: 9000 });
  return image.evaluate(async img => {
    await img.decode();
    const { width, height, bottom } = img.getBoundingClientRect();
    return { width, height, bottom };
  });
}

async function waitForImageDimension(image, dimension, matches, message) {
  const deadline = Date.now() + 9000;
  let actual;
  do {
    actual = (await imageBounds(image))[dimension];
    if (actual > 0 && matches(actual)) return actual;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw Error(`${message}, got ${actual}px`);
}

function waitForWidth(image, previous, grows, pane) {
  return waitForImageDimension(image, "width", width => grows ? width > previous : width < previous,
    `Expected ${pane} image width ${grows ? "above" : "below"} ${previous}px`);
}

async function figureBounds(image, caption, prose) {
  const deadline = Date.now() + 9000;
  let lastError;
  for (;;) {
    const handles = [];
    try {
      // Resolve the updated caption before selecting the image, since
      // Preview may still be displaying the previous render when we arrive.
      for (const locator of [caption, prose, image]) {
        const timeout = Math.max(1, deadline - Date.now());
        await locator.waitFor({ state: "visible", timeout });
        handles.push(await locator.elementHandle({ timeout }));
      }
      const [captionHandle, proseHandle, imageHandle] = handles;
      const bounds = await imageHandle.evaluate(async (img, [caption, prose]) => {
        await img.decode();
        if (![img, caption, prose].every(node => node.isConnected && node.ownerDocument === img.ownerDocument)) return null;
        const textRect = element => {
          const range = element.ownerDocument.createRange();
          range.selectNodeContents(element);
          return range.getBoundingClientRect();
        };
        const { width, height, bottom } = img.getBoundingClientRect();
        const captionRect = textRect(caption);
        return { width, height, before: captionRect.top - bottom, after: textRect(prose).top - captionRect.bottom };
      }, [captionHandle, proseHandle]);
      if (bounds) return bounds;
    } catch (error) {
      lastError = error;
    } finally {
      await Promise.allSettled(handles.map(handle => handle.dispose()));
    }
    if (Date.now() >= deadline) throw Error("Figure changed while reading its layout", { cause: lastError });
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

const imageSources = {
  markdown: /!\[[^\n]*\]\(librepaper-icon\.png\)/,
  html: /<img src="librepaper-icon\.png"[^>]*>/,
  latex: /\\begin\{figure\}[\s\S]*?\\end\{figure\}/,
};

function figurePencil(paper) {
  return paper.locator(".pmv2-figure > .pmv2-figure-source, " +
    ".compiler-source-block:has(+ :is(img, :has(img))) > button, " +
    ".compiler-source-inline:has(+ :is(img, :has(img))) > button")
    .and(paper.getByRole("button", { name: "Edit source", exact: true })).first();
}

const sourceDialog = page => page.getByRole("dialog", { name: "Edit source", exact: true });

async function applyFigureSource({ page, paper }, before, after) {
  const dialog = sourceDialog(page);
  const field = dialog.locator("textarea");
  await figurePencil(paper).click();
  assert.equal(await field.inputValue(), before, "figure overlay source mismatch");
  await field.fill(after);
  await dialog.locator('[data-pmv2-object="apply"]').click();
  await dialog.waitFor({ state: "hidden" });
}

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
    for (const [name, pane] of [["Visual", paper], ["Preview", preview]]) {
      const caption = format === "markdown"
        ? pane.locator("em").filter({ hasText: captionTo }).first()
        : pane.getByText(captionTo).first();
      const prose = pane.getByText("Welcome to LibrePaper.").first();
      const { width, height, before, after } = await figureBounds(pane.locator("img[src]").first(), caption, prose);
      assert.ok(width > 0 && height > 0, `${name} tutorial image has no dimensions`);
      assert.ok(before >= 2 && before <= 40, `${name} image-to-caption gap is ${before}px`);
      assert.ok(after >= 2 && after <= 44, `${name} caption-to-prose gap is ${after}px`);
    }
    if (format === "typst") {
      const image = paper.locator("[data-rich] img").first();
      await image.waitFor({ state: "visible" });
      const ratio = await image.evaluate(img => {
        const column = img.getRootNode().host.parentElement;
        return img.getBoundingClientRect().width / column.getBoundingClientRect().width;
      });
      if (Math.abs(ratio - 0.24) > 0.01) throw Error("Expected 24% figure width, got " + ratio);
    }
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
  if (imageSources[format]) {
    const imageSource = original.match(imageSources[format])[0];
    add("pencil-cancel", original, original, async ({ page, paper }) => {
      const dialog = sourceDialog(page);
      const field = dialog.locator("textarea");
      await figurePencil(paper).click();
      assert.equal(await field.inputValue(), imageSource, "image overlay source mismatch");
      await field.fill(imageSource.replace("librepaper-icon.png", "unused.png"));
      await dialog.locator('[data-pmv2-object="cancel"]').click();
      await dialog.waitFor({ state: "hidden" });
    });
  }
  if (format === "typst") {
    const figureSource = original.split("\n").find(line => line.startsWith('#figure(image("librepaper-icon.png"'));
    const wideSource = figureSource.replace("24%", "48%");
    const narrowSource = figureSource.replace("24%", "12%");
    add("typst-pencil-resize", original, original.replace(figureSource, narrowSource), async ctx => {
      const image = ctx.paper.locator("[data-rich] img").first();
      const previewImage = ctx.preview.locator("img").first();
      const [visualBefore, previewBefore] = await Promise.all([imageBounds(image), imageBounds(previewImage)]);
      await applyFigureSource(ctx, figureSource, wideSource);
      const [visualWide, previewWide] = await Promise.all([
        waitForWidth(image, visualBefore.width, true, "Visual"),
        waitForWidth(previewImage, previewBefore.width, true, "Preview"),
      ]);
      await applyFigureSource(ctx, wideSource, narrowSource);
      await Promise.all([
        waitForWidth(image, Math.min(visualWide, visualBefore.width), false, "Visual"),
        waitForWidth(previewImage, Math.min(previewWide, previewBefore.width), false, "Preview"),
      ]);
    });
    const absoluteSizes = [
      ["width: 4cm", "width", 4 * 96 / 2.54],
      ["width: 120pt", "width", 120 * 96 / 72],
      ["height: 2cm", "height", 2 * 96 / 2.54],
    ];
    const absoluteSource = size => figureSource.replace("width: 24%", size);
    add("typst-pencil-absolute-size", original, original.replace(figureSource, absoluteSource(absoluteSizes.at(-1)[0])),
      async ctx => {
        const image = ctx.paper.locator("[data-rich] img").first();
        let previous = figureSource;
        for (const [size, dimension, expected] of absoluteSizes) {
          const next = absoluteSource(size);
          await applyFigureSource(ctx, previous, next);
          await waitForImageDimension(image, dimension, actual => Math.abs(actual - expected) <= 2,
            `Expected Visual image ${dimension} within 2px of ${expected}px for ${size}`);
          previous = next;
        }
      });
  }
}
