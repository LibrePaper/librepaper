import assert from "node:assert/strict";
import test from "node:test";
import { mathRange } from "../../src/lib/compiler-visual/math.js";

const file = "paper.tex";
const equation = String.raw`\begin{equation}
y = x + 1
\end{equation}`;
const figure = String.raw`\begin{figure}
\includegraphics{effects.png}
\caption{Estimated effects.}
\end{figure}`;

function between(middle, right = "Estimated effects.") {
  const source = String.raw`\begin{assumption}
\begin{enumerate}
\item Treatment is random.
\end{enumerate}
\end{assumption}
${middle}
${figure}`;
  const from = source.indexOf(".") + 1, to = source.indexOf(right);
  const range = mathRange({ file, from, to, left: true, right: true }, { texts: { [file]: source } });
  return range && source.slice(range.from, range.to);
}

test("a single display following a list ends before the verified figure or caption", () => {
  assert.equal(between(equation, "\\begin{figure}"), equation);
  assert.equal(between(equation), equation);
});

test("competing displays or unknown commands do not authorize a math overlay", () => {
  for (const other of [equation, "$x$", "\\custom", "\\wrap{" + equation + "}"]) {
    assert.equal(between(other + "\n" + equation), null);
    assert.equal(between(equation + "\n" + other), null);
  }
});
