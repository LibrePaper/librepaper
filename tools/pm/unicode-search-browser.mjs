import assert from 'node:assert/strict';

export async function checkUnicodeSearch(page) {
  for(const format of ['latex','typst','markdown','quarto']) {
    const body='İ match e\u0301 👩🏽‍🔬 tail.\n';
    const source=format==='latex'?`\\documentclass{article}\n\\begin{document}\n${body}\\end{document}\n`:body;
    await page.evaluate(({format,source})=>window.mountCustomPaper(format,source),{format,source});
    const root=page.locator('.pm-paper .ProseMirror');
    await root.waitFor({state:'visible'});
    for(const [query,expected] of [['match','match'],['e','e\u0301'],['👩','👩🏽‍🔬']]) {
      await root.locator('p').first().click();
      await page.keyboard.press('Control+f');
      const input=page.locator('[data-pm-search]');
      await input.waitFor({state:'visible'});
      await input.fill(query);
      await page.waitForFunction(expected=>{
        const view=document.querySelector('.pm-paper').pmEditor;
        return view.state.doc.textBetween(view.state.selection.from,view.state.selection.to,'','\ufffc')===expected;
      },expected);
      const selected=await page.evaluate(()=>{
        const view=document.querySelector('.pm-paper').pmEditor;
        return {text:view.state.doc.textBetween(view.state.selection.from,view.state.selection.to,'','\ufffc')};
      });
      await page.keyboard.press('Escape');
      assert.equal(selected.text,expected,`${format}: exact full grapheme search selection`);
      assert.equal(await page.evaluate(()=>window.currentText()),source,`${format}: search never edits native source`);
    }
  }
}
