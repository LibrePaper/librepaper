import assert from 'node:assert/strict';

/** Rendered equation containment must preserve ink, overflow access and editing. */
export async function checkMathLayout(page) {
  for (const format of ['latex', 'typst', 'markdown', 'quarto']) {
    const tall = format === 'typst' ? 'frac(1, frac(2, frac(3, frac(4, 5))))' : String.raw`\frac{1}{\frac{2}{\frac{3}{\frac{4}{5}}}}`;
    const wide = format === 'typst' ? '1'.repeat(180) : Array.from({length:70}, (_,i)=>`x_${i+1}`).join(' + ') + ' = 987654321';
    const display = expression => format === 'latex' ? `\\[${expression}\\]` : format === 'typst' ? `$\n${expression}\n$` : `$$\n${expression}\n$$`;
    const body = `Before equation.\n\n${display(tall)}\n\nBetween equations.\n\n${display(wide)}\n\nAfter equations.\n`;
    const source = format === 'latex' ? `\\documentclass{article}\n\\begin{document}\n${body}\\end{document}\n` : body;
    await page.evaluate(({format, source})=>window.mountCustomPaper(format, source), {format, source});
    const editor = page.locator('.pm-paper .ProseMirror');
    const equations = editor.locator('.pm-display-math');
    await equations.first().waitFor({state:'visible'});
    await page.waitForFunction(()=>[...document.querySelectorAll('.pm-display-math')].length===2 && [...document.querySelectorAll('.pm-display-math')].every(element=>element.querySelector('.katex, math, svg')));
    await page.evaluate(()=>document.fonts.ready);
    const reference = await page.addStyleTag({content:'.pm-paper .pm-display-math { contain: none !important; }'});
    const intrinsic = await equations.first().evaluate(element=>element.getBoundingClientRect().height);
    await reference.evaluate(element=>element.remove());
    const measured = await equations.first().evaluate(element=>({height:element.getBoundingClientRect().height,client:element.clientHeight,scroll:element.scrollHeight}));
    assert.ok(intrinsic>40,`${format}: genuinely tall nested fraction`);
    assert.ok(Math.abs(measured.height-intrinsic)<=1,`${format}: containment preserves intrinsic fraction height`);
    assert.ok(measured.scroll<=measured.client+1,`${format}: tall formula fits vertically`);

    // Exercise horizontal overflow using its real scroll container, then prove
    // the final rendered glyph is visible inside that viewport.
    const end = await equations.last().evaluate(element=>{
      const rendered=element.querySelector('.katex-html, math, svg');
      const nodes=[rendered,...rendered.querySelectorAll('*')];
      const glyphs=nodes.filter(node=>node.children.length===0 && (node.textContent?.trim() || node instanceof SVGGraphicsElement));
      const glyph=glyphs.at(-1);
      if(!glyph)throw Error('No rendered final equation glyph');
      const scroller=[element,...element.querySelectorAll('*')].find(node=>node.scrollWidth>node.clientWidth+10 && ['auto','scroll'].includes(getComputedStyle(node).overflowX));
      if(!scroller)throw Error('No scroll viewport '+[rendered.tagName,element.clientWidth,element.scrollWidth,rendered.getBoundingClientRect().width,rendered.getBoundingClientRect().height,getComputedStyle(element).overflowX]);
      scroller.scrollIntoView({block:'center'});
      scroller.scrollLeft=0;
      const start=glyphs[0].getBoundingClientRect().left-scroller.getBoundingClientRect().left;
      scroller.scrollLeft=scroller.scrollWidth;
      const rect=glyph.getBoundingClientRect(), viewport=scroller.getBoundingClientRect();
      return {overflow:scroller.scrollWidth-scroller.clientWidth,start,end:viewport.right-rect.right,visible:start>=-1&&rect.right<=viewport.right+1&&rect.right>viewport.left};
    });
    assert.ok(end.overflow>10,`${format}: equation actually overflows horizontally`);
    assert.equal(end.visible,true,`${format}: both ends of the equation can be reached without clipping ${JSON.stringify(end)}`);

    await editor.locator('p').first().click();
    await page.keyboard.press('Home');
    let focused=false;
    for(let i=0;i<12;i++) {
      await page.keyboard.press('Tab');
      focused=await equations.first().evaluate(element=>element===document.activeElement);
      if(focused)break;
    }
    assert.equal(focused,true,`${format}: equation action reached by keyboard`);
    const outline=await equations.first().evaluate(element=>{const css=getComputedStyle(element);return {visible:element.matches(':focus-visible'),width:parseFloat(css.outlineWidth),style:css.outlineStyle,color:css.outlineColor};});
    assert.ok(outline.visible&&outline.width>0&&outline.style!=='none'&&outline.color!=='rgba(0, 0, 0, 0)',`${format}: keyboard focus has a visible outline`);
    await page.keyboard.press('Enter');
    const dialog=page.locator('dialog.pm-object-editor');
    await dialog.waitFor({state:'visible'});
    assert.ok((await dialog.locator('textarea').inputValue()).includes(format==='typst'?'frac':'\\frac'));
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
    await equations.first().evaluate(element=>{window.__mathLayoutEquation=element;window.__mathLayoutRendering=element.firstChild;});
    await editor.locator('p').filter({hasText:/^After equations\.$/}).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Updated.');
    const expected=source.replace('After equations.','After equations. Updated.');
    await page.waitForFunction(value=>window.currentText()===value,expected);
    assert.equal(await equations.first().evaluate(element=>element===window.__mathLayoutEquation&&element.firstChild===window.__mathLayoutRendering),true,`${format}: adjacent typing retains equation DOM`);
    assert.equal(await page.evaluate(()=>window.currentText()),expected,`${format}: only adjacent authored prose changes`);
  }
}
