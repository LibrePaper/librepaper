import assert from "node:assert/strict";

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
export async function checkIncluded(page, deployment, format, v2Review = false) {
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
  if (!v2Review) url.searchParams.set("visual", "v1");
  await page.goto(url.href);
  const preview = page.frameLocator('iframe[title="Document"]');
  const passage = preview.getByText("The distinctive included passage for navigation.", { exact: true });
  await passage.waitFor({ state: "visible", timeout: 60000 });
  const visual = page.getByRole("switch", { name: "Visual mode" });
  for (const [mode, sourceSelector, landing] of [
    ["visual", v2Review ? ".pm-paper .pmv2-content" : ".pm-paper .ProseMirror", ".pm-landing-flash"],
    ["source", ".cm-line", ".cm-landing-flash"],
  ]) {
    const wantVisual = mode === "visual";
    if ((await visual.getAttribute("aria-checked")) !== String(wantVisual)) await visual.click();
    await page.locator(sourceSelector).first().waitFor({state: "visible"});
    const host = page.locator(".cm-content");
    assert.match(await host.textContent(), /sections\/included/);
    await passage.dblclick({ position: { x: 40, y: 12 } });
    const flash = page.locator(landing);
    await flash.waitFor({ state: "visible", timeout: 5000 });
    assert.match(await flash.textContent(), /distinctive included passage/,
      `${format} preview jump landed in the included source in ${mode} mode`);
    assert.match(await host.textContent(), /distinctive included passage/);
    if (v2Review && wantVisual) await page.locator(".pm-paper .pmv2-content").filter({ hasText: "distinctive included passage" }).waitFor({ state: "visible" });
    await flash.waitFor({ state: "detached", timeout: 3000 });
    await page.getByText(fixture.main, {exact: true}).first().click();
    await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent.includes("sections/included"));
    if (!wantVisual) await visual.click();
    if (v2Review) await page.locator(".pm-paper .pmv2-content").waitFor({ state: "visible" });
  }
}
