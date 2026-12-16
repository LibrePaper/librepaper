import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

function parsed(source) { return schema.nodeFromJSON(parse(source, "latex")); }
function applyTextEdit(source, needle, replacement) {
  const doc = parsed(source);
  let from = null;
  doc.descendants((node, pos) => {
    if (from == null && node.isText) {
      const offset = node.text.indexOf(needle);
      if (offset >= 0) from = pos + offset;
    }
  });
  assert.notEqual(from, null, `editable text exists: ${needle}`);
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, from, from + needle.length);
  const after = before.apply(transaction);
  const result = planTransaction({ before, after, source, format: "latex", map: createPositionMap(doc, source, "latex"), transactions: [transaction] });
  assert.equal(result.reason, undefined);
  return result.source;
}
function assertAlgorithm(source, caption, expressions = []) {
  const doc = parsed(source);
  assert.equal(doc.childCount, 1);
  const algorithm = doc.child(0);
  assert.equal(algorithm.type.name, "container");
  assert.match(algorithm.attrs.environment, /^latex-layout-algorithm-/);
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const math = [];
  algorithm.descendants(node => { if (node.type.name === "math_inline") math.push(node.attrs.raw); });
  for (const expression of expressions) assert.ok(math.includes(expression), `editable math atom ${expression}`);
  assert.ok(algorithm.textContent.includes(caption));
  return { doc, algorithm, math };
}

test("algpseudocode loops and nested conditions preserve prose and math ownership", () => {
  const loops = String.raw`\begin{algorithm}
  \caption{Selection of the largest value}
  \begin{algorithmic}[1]
    \State $m \leftarrow x_1$
    \For{$i = 2$ to $n$}
      \If{$x_i > m$}
        \State $m \leftarrow x_i$
      \EndIf
    \EndFor
    \While{$m > 10$}
      \State $m \leftarrow m / 2$
    \EndWhile
    \ForAll{$j$ in $\{1, \dots, n\}$}
      \State $y_j \leftarrow x_j - m$
    \EndFor
  \end{algorithmic}
\end{algorithm}`;
  const { algorithm } = assertAlgorithm(loops, "Selection of the largest value", [String.raw`$x_i > m$`, String.raw`$m > 10$`, String.raw`$y_j \leftarrow x_j - m$`]);
  const labels = [];
  algorithm.descendants(node => { if (node.type.name === "paragraph" && node.attrs.layoutLabel) labels.push(node.attrs.layoutLabel); });
  for (const label of ["For", "If", "EndIf", "While", "EndWhile", "ForAll"]) assert.ok(labels.includes(label), label);
  assert.equal(applyTextEdit(loops, "largest value", "maximum value"), loops.replace("largest value", "maximum value"));
});

test("algpseudocode comments and function arguments remain editable around protected math", () => {
  const comments = String.raw`\begin{algorithm}
  \caption{Running mean}
  \begin{algorithmic}[1]
    \State $m \leftarrow 0$ \Comment{initialize the running mean}
    \For{$i = 1$ to $n$}
      \State $m \leftarrow m + (x_i - m)/i$ \Comment{update with $x_i$}
    \EndFor
  \end{algorithmic}
\end{algorithm}`;
  const commentDoc = assertAlgorithm(comments, "Running mean", [String.raw`$m \leftarrow 0$`, String.raw`$m \leftarrow m + (x_i - m)/i$`, String.raw`$x_i$`]);
  assert.ok(commentDoc.algorithm.textContent.includes("initialize the running mean"));
  assert.equal(applyTextEdit(comments, "initialize the running mean", "initialize the estimate"), comments.replace("initialize the running mean", "initialize the estimate"));

  const fn = String.raw`\begin{algorithm}
  \caption{Sample mean}
  \begin{algorithmic}[1]
    \Function{Mean}{$x$}
      \State $s \leftarrow 0$
      \For{$i = 1$ to $n$}
        \State $s \leftarrow s + x_i$
      \EndFor
      \State \Return $s / n$
    \EndFunction
  \end{algorithmic}
\end{algorithm}`;
  assertAlgorithm(fn, "Sample mean", [String.raw`$x$`, String.raw`$s \leftarrow 0$`, String.raw`$s / n$`]);
  assert.equal(applyTextEdit(fn, "Mean", "Average"), fn.replace("Mean", "Average"));
});

test("algpseudocode Require and Ensure text remains editable", () => {
  const source = String.raw`\begin{algorithm}
  \caption{Binary search}
  \begin{algorithmic}[1]
    \Require sorted array $A$ of length $n$, target $t$
    \Ensure index $i$ with $A_i = t$, or $-1$
    \State $i \leftarrow -1$
  \end{algorithmic}
\end{algorithm}`;
  const { algorithm } = assertAlgorithm(source, "Binary search", [String.raw`$A$`, String.raw`$n$`, String.raw`$t$`, String.raw`$A_i = t$`, String.raw`$i \leftarrow -1$`]);
  assert.ok(algorithm.textContent.includes("sorted array"));
  assert.ok(algorithm.textContent.includes("target"));
  assert.equal(applyTextEdit(source, "sorted array", "ordered array"), source.replace("sorted array", "ordered array"));
});

test("algorithm2e input, output and nested control blocks keep source overlays", () => {
  const kwtypes = String.raw`\begin{algorithm}[H]
  \SetAlgoLined
  \KwIn{array $A$ of length $n$}
  \KwOut{sorted array $A$}
  \caption{Insertion sort}
  \For{$i \leftarrow 2$ \KwTo $n$}{
    $key \leftarrow A[i]$\;
    $j \leftarrow i - 1$\;
    \While{$j > 0 \land A[j] > key$}{
      $A[j+1] \leftarrow A[j]$\;
      $j \leftarrow j - 1$\;
    }
    $A[j+1] \leftarrow key$\;
  }
\end{algorithm}`;
  const { algorithm } = assertAlgorithm(kwtypes, "Insertion sort", [String.raw`$i \leftarrow 2$`, String.raw`$n$`, String.raw`$key \leftarrow A[i]$`, String.raw`$j > 0 \land A[j] > key$`, String.raw`$A[j+1] \leftarrow key$`]);
  assert.ok(algorithm.textContent.includes("sorted array"));
  const kwLabels = [];
  algorithm.descendants(node => { if (node.type.name === "paragraph" && node.attrs.layoutLabel) kwLabels.push(node.attrs.layoutLabel); });
  assert.ok(kwLabels.includes("To"));
  assert.equal(applyTextEdit(kwtypes, "Insertion sort", "Insertion method"), kwtypes.replace("Insertion sort", "Insertion method"));
  assert.equal(applyTextEdit(kwtypes, "array", "vector"), kwtypes.replace("array", "vector"));

  const control = String.raw`\begin{algorithm}[H]
  \caption{Two-branch update}
  \eIf{$x > 0$}{
    $y \leftarrow \log x$\;
  }{
    $y \leftarrow 0$\;
  }
  \For{$i \in I$}{
    $s \leftarrow s + y_i$\;
  }
\end{algorithm}`;
  const controlDoc = assertAlgorithm(control, "Two-branch update", ["$x > 0$", String.raw`$y \leftarrow \log x$`, String.raw`$y \leftarrow 0$`, String.raw`$s \leftarrow s + y_i$`]);
  assert.equal(controlDoc.algorithm.attrs.environment, "latex-layout-algorithm-algorithm2e");
  const controlLabels = [];
  controlDoc.algorithm.descendants(node => { if (node.type.name === "paragraph" && node.attrs.layoutLabel) controlLabels.push(node.attrs.layoutLabel); });
  assert.ok(controlLabels.includes("Else"));
  assert.ok(controlLabels.includes("Then"));
  assert.equal(applyTextEdit(control, "Two-branch update", "Conditional update"), control.replace("Two-branch update", "Conditional update"));
});

test("unsupported algorithm2e body syntax stays a protected native block", () => {
  const source = String.raw`\begin{algorithm}[H]
  \caption{Unmapped command}
  \CustomKeyword{x}
\end{algorithm}`;
  const doc = parsed(source);
  assert.equal(doc.child(0).type.name, "raw_block");
  assert.equal(serialize(doc.toJSON(), "latex"), source);
});
