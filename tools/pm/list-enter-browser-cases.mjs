import assert from "node:assert/strict";

async function mount(page, format, source) {
  await page.evaluate(({format, source}) => window.mountCustomPaper(format, source), {format, source});
  await page.locator(".ProseMirror").waitFor();
}

async function runSequence(page, format, source) {
  await mount(page, format, source);
  assert.equal(await page.evaluate(() => window.caretAt("Second.", "Second.".length)), true);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Third.");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Next.");
  return page.evaluate(() => window.currentText());
}

export async function checkListEnter(page) {
  const markdown = await runSequence(page, "markdown", "1. First.\n2. Second.\n");
  assert.equal(markdown, "1. First.\n2. Second.\n3. Third.\n\nNext.\n");

  const quarto = await runSequence(page, "quarto", "1. First.\n2. Second.\n");
  assert.equal(quarto, "1. First.\n2. Second.\n3. Third.\n\nNext.\n");
  const repeatedNumbers = await runSequence(page, "markdown", "1. First.\n1. Second.\n");
  assert.equal(repeatedNumbers, "1. First.\n1. Second.\n1. Third.\n\nNext.\n");

  for (const [format, first, second, third] of [
    ["markdown", "a.", "b.", "c."],
    ["markdown", "i.", "ii.", "iii."],
    ["quarto", "#.", "#.", "#."],
  ]) {
    const source = first + " First.\n" + second + " Second.\n";
    assert.equal(await runSequence(page, format, source), source + third + " Third.\n\nNext.\n");
  }

  const typst = await runSequence(page, "typst", "#block[\n+ First.\n+ Second.\n]");
  assert.equal(typst, "#block[\n+ First.\n+ Second.\n+ Third.\nNext.\n]");
  const typstTopLevel = await runSequence(page, "typst", "+ First.\n+ Second.\n");
  assert.equal(typstTopLevel, "+ First.\n+ Second.\n+ Third.\nNext.\n");

  for (const source of [
    "#let assumption(title, body) = block[For #title: #body]\n#assumption[Title][\n  Suppose that $X$ is measured.\n  + First.\n  + Second.\n]",
    "#block[\n  *Assumption (Title).* Suppose that $X$ is measured.\n  + First.\n  + Second.\n]",
  ]) {
    const nested = await runSequence(page, "typst", source);
    const expected = source.replace("  + Second.\n]", "  + Second.\n  + Third.\n  Next.\n]");
    assert.equal(nested, expected, "Typst list exit retains the enclosing block indentation");
  }

  const latexSource = String.raw`\begin{proof}
\begin{enumerate}
\item First.
\item Second.
\end{enumerate}
\end{proof}`;
  const latex = await runSequence(page, "latex", latexSource);
  assert.equal(latex, String.raw`\begin{proof}
\begin{enumerate}
\item First.
\item Second.
\item Third.
\end{enumerate}
Next.
\end{proof}`);

  const labeledLatexSource = String.raw`\begin{enumerate}
  \item[First] First.
  \item Second.
\end{enumerate}`;
  const labeledLatex = await runSequence(page, "latex", labeledLatexSource);
  assert.equal(labeledLatex, String.raw`\begin{enumerate}
  \item[First] First.
  \item Second.
  \item Third.
\end{enumerate}
Next.`);

  const resumedLatexSource = String.raw`\begin{enumerate}[start=4]
\item First.
\item Second.
\end{enumerate}

Text between the lists.

\begin{enumerate}[resume]
\item Later.
\end{enumerate}`;
  const resumedLatex = await runSequence(page, "latex", resumedLatexSource);
  assert.equal(resumedLatex, String.raw`\begin{enumerate}[start=4]
\item First.
\item Second.
\item Third.
\end{enumerate}
Next.

Text between the lists.

\begin{enumerate}[resume]
\item Later.
\end{enumerate}`);
  assert.equal(await page.locator(".ProseMirror ol").nth(1).getAttribute("start"), "7");
}
