import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const tutorials = { org: "org", markdown: "md", quarto: "qmd", latex: "tex", typst: "typ" };
const modes = ["light", "dark"];
const widths = [400, 1200];
const rule = ["border-top-width", "border-top-color", "border-bottom-width", "border-bottom-color"];
const padding = ["padding-top", "padding-right", "padding-bottom", "padding-left"];
const spacing = ["margin-top", "margin-bottom"];
const type = ["font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing", "color"];
const heading = [...type, ...spacing, "text-align", "text-wrap"];
const prose = [...type, ...spacing, "font-variant-numeric"];
const code = [...type, ...spacing, ...padding, ...rule, "background-color", "border-radius"];
const table = [...type, ...rule, "border-collapse", "font-variant-numeric"];
const cell = [...type, ...padding, "text-align", "vertical-align"];

function probes(format, imageUrl) {
  const title = {
    org: "<header class='title-block'><h1 class='title'></h1></header>",
    quarto: "<header id='title-block-header'><h1 class='title'></h1></header>",
    latex: "<h1 class='ltx_title_document'></h1>",
  }[format] ?? "<h1></h1>";
  const level = format === "org" ? "h1" : "h2";
  const section = format === "latex" ? "<h2 class='ltx_title_section'></h2>" : `<${level}></${level}>`;
  const probes = [
    { name: "title", editor: "h1", text: "Learn LibrePaper with ", html: title, reference: "h1", properties: heading, geometry: ["width"] },
    { name: "section heading", editor: "h1,h2", text: "Source and preview", html: section, reference: level, properties: heading, geometry: ["width", "height"] },
    { name: "opening prose", editor: "p", text: "Welcome to LibrePaper.", html: "<p></p>", reference: "p", properties: prose, geometry: format === "latex" ? ["width"] : ["width", "height"] },
  ];
  const imageWidth = { org: "24%", latex: "22%", typst: "24%" }[format];
  const figure = `<figure><img src="${imageUrl}" alt=""${imageWidth ? ` style="width:${imageWidth}"` : ""}><figcaption></figcaption></figure>`;
  probes.push(
    { name: "figure caption", editor: "figure figcaption", text: "The LibrePaper icon",
      html: figure, reference: "figcaption", properties: [...type, "margin-top", "text-align"] },
    { name: "figure image", editor: "figure:has(figcaption) > img", html: figure, reference: "img",
      properties: [...padding, "border-radius", "filter", "outline-width"], geometry: imageWidth ? ["width"] : [] },
  );
  if (["org", "markdown", "quarto"].includes(format)) {
    probes.push({
      name: "code block", editor: "pre", text: format === "quarto" ? "values <- c(" : "mean(c(2, 4, 6, 8))",
      html: "<pre><code>mean(c(2, 4, 6, 8))</code></pre>", reference: "pre", properties: code, geometry: ["width"],
    });
  }
  if (format === "org") {
    const html = "<table><thead><tr><td>Format</td><td>Main file</td><td>Section</td></tr></thead>" +
      "<tbody><tr><td>Markdown</td><td><code>librepaper.md</code></td><td><code>sections/rendering.md</code></td></tr></tbody></table>";
    probes.push(
      { name: "table", editor: "table", text: "Main file", html, reference: "table", properties: table },
      { name: "table header", editor: "th, td", text: "Main file", html, reference: "thead td:nth-child(2)", properties: cell, geometry: ["height"] },
      { name: "table body", editor: "td", text: "Markdown", html, reference: "tbody td:first-child", properties: cell, geometry: ["height"] },
    );
  }
  return probes;
}

async function readTutorial(format, extension) {
  const folder = new URL(`../../docs/examples/tutorial-${format}/`, import.meta.url);
  const read = (path, encoding) => readFile(new URL(path, folder), encoding);
  const source = await read(`librepaper.${extension}`, "utf8");
  const image = await read("librepaper-icon.png");
  const digest = createHash("sha256").update(image).digest("hex");
  const sections = (await readdir(new URL("sections/", folder))).map(file => `sections/${file}`);
  const files = await Promise.all(["references.bib", ...sections].map(async path => [path, await read(path, "utf8")]));
  return { format, source, files, digest, imageUrl: `data:image/png;base64,${image.toString("base64")}` };
}

function measure(element, { properties, geometry }) {
  const style = element.ownerDocument.defaultView.getComputedStyle(element);
  const rect = element.getBoundingClientRect();
  return {
    styles: Object.fromEntries(properties.map(key => [key, style.getPropertyValue(key)])),
    geometry: Object.fromEntries((geometry ?? []).map(key => [key, rect[key]])),
  };
}

async function mountReference(page, cases, mode) {
  await page.evaluate(async ({ cases, mode }) => {
    const editor = document.querySelector(".pmv2-content");
    const style = getComputedStyle(editor);
    // Compare the same text column and palette. The app and the preview
    // intentionally have different page gutters and outer backgrounds.
    const width = editor.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const paper = style.getPropertyValue("--lp-paper");
    const ink = style.getPropertyValue("--lp-ink");
    const frame = document.createElement("iframe");
    frame.id = "pm-v2-house-reference";
    frame.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:800px;border:0`;
    const loaded = new Promise(resolve => frame.addEventListener("load", resolve, { once: true }));
    frame.srcdoc = `<!doctype html><html lang="en" class="${mode === "dark" ? "lp-dark" : ""}" style="--lp-paper:${paper};--lp-ink:${ink}"><head>
      <style>${window.houseCss}</style>
      <style>body{container-type:inline-size;width:${width}px;max-width:none;padding:0}</style>
      </head><body>${cases.map(({ html }, index) => `<div id="probe-${index}">${html}</div>`).join("")}</body></html>`;
    document.body.append(frame);
    await loaded;
    const reference = frame.contentDocument;
    for (const { family, descriptors, data } of await window.documentFonts()) {
      reference.fonts.add(new frame.contentWindow.FontFace(family, data, descriptors));
    }
    await document.fonts.ready;
  }, { cases, mode });
}

/** Compare the real editor against semantic HTML under the bundled house CSS. */
export async function checkV2Explore(page, screenshots) {
  const originalUrl = page.url();
  const originalViewport = page.viewportSize();
  const originalMode = await page.locator("html").getAttribute("data-mode");
  const failures = [];
  if (screenshots) await mkdir(screenshots, { recursive: true });
  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.set("visual", "v2");
    history.replaceState(null, "", url);
  });
  try {
    for (const [format, extension] of Object.entries(tutorials)) {
      const tutorial = await readTutorial(format, extension);
      const mounted = await page.evaluate(async ({ format, source, files, digest, imageUrl }) => {
        const icon = "librepaper-icon.png";
        const current = await window.mountCustomPaper(format, source, "default", {
          assetFixture: { [icon]: digest },
          imageUrl: async path => path === icon ? imageUrl : null,
        });
        for (const [path, text] of files) window.addTestFile(path, text);
        return current;
      }, tutorial);
      assert.equal(mounted, tutorial.source, `${format} tutorial source was mounted intact`);
      const editor = page.locator(".pmv2-content");
      await editor.waitFor({ state: "visible" });
      const cases = probes(format, tutorial.imageUrl);
      if (format === "org") {
        await editor.locator(".pmv2-rendered-display").first().waitFor({ state: "visible" }).catch(error => {
          throw new Error("The Org tutorial standard-error equation did not render in the visual editor", { cause: error });
        });
      }
      for (const { editor: selector, name, text } of cases) {
        await editor.locator(selector).filter({ hasText: text }).first().waitFor({ state: "visible" }).catch(error => {
          throw new Error(`${format} tutorial is missing a visible ${name} ${text ? `containing "${text}"` : ""}`, { cause: error });
        });
      }
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        for (const mode of modes) {
          await page.evaluate(mode => { document.documentElement.dataset.mode = mode; }, mode);
          await page.mouse.move(0, 0);
          await mountReference(page, cases, mode);
          const frame = page.locator("#pm-v2-house-reference");
          try {
            for (const [index, probe] of cases.entries()) {
              const actual = editor.locator(probe.editor).filter({ hasText: probe.text }).first();
              const expected = page.frameLocator("#pm-v2-house-reference").locator(`#probe-${index} ${probe.reference}`);
              const text = await actual.textContent();
              await expected.evaluate(async (element, text) => {
                if (element.matches("h1,h2,p,figcaption")) element.textContent = text;
                if (element instanceof element.ownerDocument.defaultView.HTMLImageElement) await element.decode();
                element.getBoundingClientRect();
                await element.ownerDocument.fonts.ready;
              }, text);
              const [edit, house] = await Promise.all([actual.evaluate(measure, probe), expected.evaluate(measure, probe)]);
              const label = `${format} ${mode} ${width}px, ${probe.name}`;
              for (const [key, value] of Object.entries(edit.styles)) {
                if (value !== house.styles[key]) failures.push(`${label}, ${key}: editor ${value}, house HTML ${house.styles[key]}`);
              }
              for (const [key, value] of Object.entries(edit.geometry)) {
                if (Math.abs(value - house.geometry[key]) > 1) failures.push(`${label}, ${key}: editor ${value}px, house HTML ${house.geometry[key]}px`);
              }
            }
            if (screenshots) await page.screenshot({ path: join(screenshots, `${format}-${mode}-${width}.png`), animations: "disabled" });
          } finally {
            await frame.evaluate(element => element.remove());
          }
        }
      }
    }
  } finally {
    if (originalViewport) await page.setViewportSize(originalViewport);
    await page.evaluate(({ url, mode }) => {
      history.replaceState(null, "", url);
      document.documentElement.dataset.mode = mode;
    }, { url: originalUrl, mode: originalMode });
  }
  assert.equal(failures.length, 0, `Tutorial styles differ from the house HTML:\n${failures.join("\n")}`);
}
