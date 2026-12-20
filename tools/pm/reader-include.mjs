import assert from "node:assert/strict";

function readSource(wantVisual) {
  return wantVisual
    ? document.querySelector(".pm-paper")?.pmV2?.getSnapshot().source
    : document.querySelector(".cm-content")?.textContent;
}

const fixtures = {
  latex: {
    main: "main.tex",
    files: {
      "main.tex": String.raw`\documentclass{article}
\begin{document}
\section{Included review}
\input{sections/included.tex}
\end{document}`,
      "sections/included.tex": "The distinctive included passage for navigation.\n",
    },
  },
  typst: {
    main: "main.typ",
    files: {
      "main.typ": '#include "sections/included.typ"\n',
      "sections/included.typ": "= Included review\n\nThe distinctive included passage for navigation.\n",
    },
  },
};

/** Publish a real multi-file project, then check included-file preview/source navigation. */
export async function checkIncluded(page, deployment, format) {
  const fixture = fixtures[format];
  assert.ok(fixture, `Unsupported included-file format: ${format}`);
  const form = new FormData();
  form.set("title", `Included navigation ${format}`);
  form.set("main", fixture.main);
  for (const [path, text] of Object.entries(fixture.files)) form.append("file", new Blob([text]), path);
  const response = await fetch(new URL("/api/documents", deployment.base), {
    method: "POST",
    headers: { cookie: deployment.cookie, "x-librepaper-client": "1" },
    body: form,
  });
  const published = await response.json();
  assert.equal(response.status, 201, `publish included ${format}: ${JSON.stringify(published)}`);
  const url = new URL(`/docs/${published.slug}`, deployment.browserBase);
  await page.goto(url.href);
  const preview = page.frameLocator('iframe[title="Document"]');
  const passage = preview.getByText("The distinctive included passage for navigation.", { exact: true });
  await passage.waitFor({ state: "visible", timeout: 60000 });
  const visual = page.locator("#reader-source .editor-mode-picker button[data-mode='visual']");
  for (const [mode, sourceSelector, landing] of [
    ["visual", ".pm-paper .pmv2-content", ".pm-landing-flash"],
    ["source", ".cm-line", ".cm-landing-flash"],
  ]) {
    const wantVisual = mode === "visual";
    const requestedMode = page.locator(`#reader-source .editor-mode-picker button[data-mode='${mode}']`);
    if ((await requestedMode.getAttribute("aria-pressed")) !== "true") await requestedMode.click();
    await page.locator(sourceSelector).first().waitFor({state: "visible"});
    assert.match(await page.evaluate(readSource, wantVisual), /sections\/included/);
    await passage.dblclick({ position: { x: 40, y: 12 } });
    const flash = page.locator(landing);
    await flash.waitFor({ state: "visible", timeout: 5000 });
    assert.match(await flash.textContent(), /distinctive included passage/,
      `${format} preview jump landed in the included source in ${mode} mode`);
    assert.match(await page.evaluate(readSource, wantVisual), /distinctive included passage/);
    if (wantVisual) await page.locator(".pm-paper .pmv2-content").filter({ hasText: "distinctive included passage" }).waitFor({ state: "visible" });
    await flash.waitFor({ state: "detached", timeout: 3000 });
    await page.getByText(fixture.main, {exact: true}).first().click();
    await page.waitForFunction(wantVisual => {
      const source = wantVisual
        ? document.querySelector(".pm-paper")?.pmV2?.getSnapshot().source
        : document.querySelector(".cm-content")?.textContent;
      return source?.includes("sections/included");
    }, wantVisual);
    if (!wantVisual) await visual.click();
    await page.locator(".pm-paper .pmv2-content").waitFor({ state: "visible" });
  }
}
