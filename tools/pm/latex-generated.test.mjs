import assert from "node:assert/strict";
import test from "node:test";
import { parse, serialize } from "../../web/src/lib/prosemirror/core.js";

for (const source of [
  String.raw`\begin{itemize}
  \foreach \site in {North, Central, South} {\item Plot \site.}
\end{itemize}`,
  String.raw`\begin{enumerate}
  \renewcommand{\labelenumi}{(\alph{enumi})}
  \item First option.
  \item Second option.
\end{enumerate}`,
  String.raw`\long\def\boxnote#1{\par\fbox{\parbox{0.9\linewidth}{#1}}\par}`,
]) {
  test(`generated syntax remains native: ${source.split("\n")[0]}`, () => {
    const document = `Before stays.\n\n${source}\n\nAfter stays.`;
    const doc = parse(document, "latex");
    assert.ok(doc.content.some(block => block.type === "raw_block" && block.attrs.value.trim() === source));
    assert.equal(doc.content[0].type, "paragraph");
    assert.equal(doc.content.at(-1).type, "paragraph");
    assert.equal(serialize(doc, "latex"), document);
  });
}

test("ordinary lists remain editable", () => {
  const doc = parse(String.raw`\begin{itemize}\item First.\item Second.\end{itemize}`, "latex");
  assert.equal(doc.content[0].type, "bullet_list");
});
