import assert from 'node:assert/strict';

const gatePages = new WeakSet();

const duplicate = 'The repeated passage remains identical.';
export function staleSource(format) {
  const body = `First context.\n\n${duplicate}\n\nMiddle context.\n\n${duplicate}\n\nLast context.\n`;
  return format === 'latex' ? `\\documentclass{article}\n\\begin{document}\n${body}\\end{document}\n` : body;
}

/** Delay a genuine iframe click message across an authored source replacement. */
export async function checkReaderStale(page, deployment, format, readSource) {
  if (!gatePages.has(page)) {
    // Capture phase is installed before Reader registers its message listener.
    await page.addInitScript(() => {
      window.staleClickGate = { armed:false, held:null };
      window.addEventListener('message', event => {
        const gate = window.staleClickGate;
        if (!gate.armed || !event.data?.librepaper || event.data.type !== 'click') return;
        gate.held={data:event.data,origin:event.origin,source:event.source};
        event.stopImmediatePropagation();
      },true);
    });
    gatePages.add(page);
  }
  const v2 = process.env.LIBREPAPER_PM_V2_REVIEW === "1" && process.env.LIBREPAPER_PM_STALE_PREVIEW === "1";
  for (const mode of ['source', 'visual']) {
    const source = staleSource(format);
    const doc = await deployment.publish({title:`Stale ${format} ${mode}`,source_format:format,source});
    await page.goto(new URL(`/docs/${doc.slug}${v2 ? "" : "?visual=v1"}`,deployment.browserBase).href);
    await page.locator(v2 ? ".pm-paper .pmv2-content" : ".pm-paper .ProseMirror").waitFor({ state: "visible" });
    const visual = page.getByRole('switch',{name:'Visual mode'});
    if ((await visual.getAttribute('aria-checked')==='true') !== (mode==='visual')) await visual.click();
    const toggle = page.getByRole('button',{name:'Keep in step'});
    if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
    const preview = page.frameLocator('iframe[title="Document"]');
    const target = preview.getByText(duplicate,{exact:true}).first();
    await target.waitFor({timeout:60000});
    await page.evaluate(()=>{window.staleClickGate.armed=true;});
    await target.click();
    await page.waitForFunction(()=>Boolean(window.staleClickGate.held));
    const selector = mode==='visual' ? (v2 ? '.pm-paper .pmv2-content p' : '.pm-paper .ProseMirror p') : '.cm-line';
    await page.locator(selector).filter({hasText:duplicate}).first().click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.keyboard.type('Removed target.');
    const expected = source.replace(duplicate,'Removed target.');
    await readSource(doc.slug, expected);
    await page.locator(selector).filter({hasText:'Last context.'}).click();
    await page.keyboard.press('End');
    const capture = () => page.evaluate(mode => {
      const selection = getSelection();
      return {anchor:selection?.anchorOffset,focus:selection?.focusOffset,text:selection?.anchorNode?.textContent,
        focused:document.activeElement?.className,scroll:document.querySelector(mode === 'visual' ? '.pm-app-scroll' : '.cm-scroller')?.scrollTop ?? null};
    }, mode);
    // Let the preceding authored caret and linked-preview scrolling settle.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const before = await capture();
    assert.notEqual(before.scroll, null, `${format} ${mode}: actual editor scroller exists`);
    await page.evaluate(()=>{
      const gate = window.staleClickGate;
      gate.armed=false;
      const held = gate.held;
      window.dispatchEvent(new MessageEvent('message',held));
      gate.held=null;
    });
    await page.waitForTimeout(400);
    assert.deepEqual(await capture(), before,`${format} ${mode}: stale click must not retarget identical surviving text or steal focus`);
    await readSource(doc.slug, expected);

    // Positive control: after fresh rendering, the real surviving passage must
    // still navigate. A blanket rejection of preview clicks cannot pass.
    await preview.getByText('Removed target.', { exact: true }).waitFor({ timeout: 60000 });
    const survivor = preview.getByText(duplicate, { exact: true });
    assert.equal(await survivor.count(), 1, 'fresh preview has only the surviving duplicate');
    await survivor.click();
    await page.waitForTimeout(350);
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'IFRAME', `${format} ${mode}: fresh single click keeps preview focus`);
    // The iframe still owns focus, so read the visual editor's own selection.
    if (mode === "visual") {
      assert.equal(await page.evaluate(v2 => {
        const paper = document.querySelector(".pm-paper");
        return (v2 ? paper.pmV2.view : paper.pmEditor).state.selection.$head.parent.textContent;
      }, v2),
        duplicate, `${format}: fresh visual click targets the surviving passage`);
    } else {
      await page.locator(".cm-content").first().focus();
      await page.waitForFunction(text => getSelection()?.anchorNode?.textContent?.includes(text), duplicate, { timeout: 5000 });
    }
    await readSource(doc.slug, expected);
  }
}
