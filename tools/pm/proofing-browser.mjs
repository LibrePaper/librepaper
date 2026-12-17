import assert from 'node:assert/strict';

/** Preference changes update inherited native proofing without replacing the writing view. */
export async function checkProofing(page) {
  for (const format of ['latex','typst','markdown','quarto']) {
    const body='Proofing preference paragraph.\n\nFollowing paragraph.\n';
    const source=format==='latex'?`\\documentclass{article}\n\\begin{document}\n${body}\\end{document}\n`:body;
    await page.evaluate(({format,source})=>window.mountCustomPaper(format,source,'default',{proofing:'off'}),{format,source});
    const root=page.locator('.pm-paper .ProseMirror');
    await root.waitFor({state:'visible'});
    await root.evaluate(element=>{window.__proofingRoot=element;});
    assert.equal(await root.evaluate(element=>element.spellcheck),false,`${format}: initial off honored`);
    await root.locator('p').filter({hasText:/^Proofing preference paragraph\.$/}).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Edited.');
    const edited=source.replace('paragraph.\n','paragraph. Edited.\n');
    await page.waitForFunction(value=>window.currentText()===value,edited);
    for(const setting of ['browser','off','browser','off']) {
      await page.evaluate(value=>window.editorComponent().$set({proofing:value}),setting);
      await page.waitForFunction(value=>document.querySelector('.pm-paper .ProseMirror')?.spellcheck===(value==='browser'),setting);
      assert.equal(await root.evaluate(element=>element===window.__proofingRoot),true,`${format}: preference change preserves DOM identity`);
      assert.equal(await page.evaluate(()=>window.currentText()),edited,`${format}: preference change preserves source`);
    }
    await page.keyboard.press('Control+z');
    await page.waitForFunction(value=>window.currentText()===value,source);
    await page.keyboard.press('Control+Shift+z');
    await page.waitForFunction(value=>window.currentText()===value,edited);
    assert.equal(await root.evaluate(element=>element===window.__proofingRoot),true,`${format}: history retains writing view`);
  }
}
