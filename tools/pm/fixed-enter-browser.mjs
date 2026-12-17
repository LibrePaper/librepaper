import assert from "node:assert/strict";

const figureSource = String.raw`\documentclass{article}
\begin{document}
\begin{figure}
\includegraphics[width=\linewidth]{image.png}
\caption{Caption text}
\end{figure}
\end{document}`;
const tableSource = String.raw`\documentclass{article}
\begin{document}
\begin{tabular}{ll}
Cell text & 4 \\
Other & 5
\end{tabular}
\end{document}`;

async function mount(page, source) {
  await page.evaluate(value => window.mountCustomPaper("latex", value), source);
  await page.locator(".ProseMirror").waitFor();
}

async function editAtEnd(page, source, text, label) {
  await mount(page, source);
  assert.equal(await page.evaluate(({ text, length }) => window.caretAt(text, length), { text, length: text.length }), true,
    `${label}: caret placement`);
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => window.currentText()), source, `${label}: Enter leaves native source unchanged`);
  await page.keyboard.type("X");
  assert.equal(await page.evaluate(() => window.currentText()), source.replace(text, `${text}X`), `${label}: typing remains natively editable`);
}

export async function checkFixedEnter(page) {
  await editAtEnd(page, figureSource, "Caption text", "figure caption");
  await editAtEnd(page, tableSource, "Cell text", "table cell");
}
