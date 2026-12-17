import assert from 'node:assert/strict';
import test from 'node:test';
import { parse, serialize } from '../../web/src/lib/prosemirror/core.js';
for (const [source, word] of [
  [String.raw`{\itshape Vol}\/ and the next word are spaced.`, 'Vol'],
  [String.raw`The model needs \begin{inparaenum}
\item rainfall,
\item temperature, and
\item soil moisture.
\end{inparaenum}`, 'rainfall,'],
  [String.raw`\beamerbutton{Show details}`, 'Show details'],
  [String.raw`The \so{spaced} word.`, 'spaced'],
  [String.raw`\MakeUppercase{methods}`, 'methods'],
  [String.raw`\fbox{\strut Note}`, 'Note'],
  [String.raw`\subparagraph{Sensitivity.} Estimates are stable.`, 'Sensitivity.'],
  [String.raw`\begin{compactitem}
\item Rainfall.
\item Yield.
\end{compactitem}`, 'Rainfall.'],
]) test(`native literal edit ${word}`, () => {
  const doc = parse(source, 'latex');
  assert.equal(serialize(doc, 'latex'), source);
  let found = false;
  const visit = node => {
    if (!found && node.type === 'text' && node.text.includes(word)) { node.text = node.text.replace(word, 'Changed'); found = true; }
    for (const child of node.content || []) visit(child);
  };
  visit(doc);
  assert.equal(found, true);
  assert.equal(serialize(doc, 'latex'), source.replace(word, 'Changed'));
});


test('italic correction stays attached to its native italic wrapper', () => {
  const source = String.raw`{\itshape Vol}\/ and the next word are spaced.`;
  const json = parse(source, 'latex');
  let visible = '';
  const visit = node => { if (node.type === 'text') visible += node.text; for (const child of node.content || []) visit(child); };
  visit(json);
  assert.equal(visible.includes(String.raw`\/`), false);
  assert.equal(serialize(json, 'latex'), source);
});
