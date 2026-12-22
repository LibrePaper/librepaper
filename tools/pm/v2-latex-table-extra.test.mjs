import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

function change(source, word, text) {
  const parsed = parseDocument(source, "latex");
  const field = parsed.fields.find(field => field.text.includes(word));
  assert.ok(field, `missing literal cell ${word}`);
  const from = field.text.indexOf(word);
  const plan = planEdit(parsed, { kind: "replace", id: field.id, from, to: from + word.length, text });
  assert.ok(plan, `refused literal cell ${word}`);
  assert.equal(plan.source, source.replace(word, text));
  return plan.source;
}
for (const [name, arguments_] of [
  ["tabular", "{lr}"], ["tabular*", String.raw`{\linewidth}{l@{\extracolsep{\fill}}r}`],
  ["tabularx", String.raw`{\textwidth}{l X}`], ["tabulary", String.raw`{.8\linewidth}{L R}`], ["longtable", "{lr}"],
]) test(`${name}: literal cells retain exact surrounding bytes across consecutive edits`, () => {
  const source = `\\begin{${name}}${arguments_}\n` + String.raw`\toprule
Model & Description \\
\midrule
Survey & Weighted sample \\[3pt]
\bottomrule
` + `\\end{${name}}\n\nFollowing.`;
  let edited = change(source, "Weighted", "Random");
  edited = change(edited, "Random", "Complete");
  edited = change(edited, "Model", "Method");
  change(edited, "Following", "Afterwards");
});

test("braced S-column headers are literal without exposing the column program", () => {
  const source = String.raw`\begin{tabular}{l S[table-format=1.3] S[table-format=2.1]}
\hline
{Estimate} & {SE} & {N} \\
\hline
Age & 0.031 & 12.4 \\
\hline
\end{tabular}`;
  change(source, "Estimate", "Coefficient");
  const text = parseDocument(source, "latex").fields.map(field => field.text).join("");
  assert.equal(text.includes("table-format"), false);
  assert.equal(text.includes("hline"), false);
});

test("longtable repeated headers and literal data survive page markers", () => {
  const source = String.raw`\begin{longtable}{lr}
Variable & Mean \\
\endfirsthead
Variable & Mean \\
\endhead
\multicolumn{2}{r}{Continued} \\
\endfoot
\hline
\endlastfoot
Age & 42.1 \\
Income & 51.7 \\
\end{longtable}`;
  const edited = change(source, "Age", "Years");
  change(edited, "Income", "Salary");
  const text = parseDocument(edited, "latex").fields.map(field => field.text).join("");
  for (const syntax of ["endfirsthead", "endhead", "endfoot", "endlastfoot", "multicolumn"]) assert.equal(text.includes(syntax), false);
  change(edited, "Continued", "More");
});

test("comments and escaped cell separators never become extra cells", () => {
  const source = String.raw`\begin{tabular}{ll}
% Hidden & comment \\
A \& B & \textbf{Visible} \\
\end{tabular}`;
  change(source, "Visible", "Edited");
  const parsed = parseDocument(source, "latex");
  assert.equal(parsed.blocks[0].children[0].children.length, 2);
  assert.equal(parsed.fields.some(field => field.text.includes("Hidden")), false);
});

test("computed layouts, nested environments and broken arguments remain protected", () => {
  for (const source of [
    String.raw`\begin{tblr}{colspec={lr}}Secret & Value \\ \end{tblr}`,
    String.raw`\begin{tabularx}{broken Secret & Value \\ \end{tabularx}`,
    String.raw`\begin{tabular}{lc}Group & \begin{tabular}{c}Secret \\ More\end{tabular} \\ \end{tabular}`,
  ]) assert.equal(parseDocument(source, "latex").fields.some(field => field.text.includes("Secret")), false);
});
