import assert from "node:assert/strict";
import test from "node:test";
import { authored, classify } from "./v2-authored.mjs";

const spans = (text, format) => {
  const known = authored(text, format);
  return known && [known.category, ...known.spans.map(span => text.slice(span.from, span.to))];
};
const at = (source, text) => ({ from: source.indexOf(text), to: source.indexOf(text) + text.length });
const field = (source, text, value) => ({ ...at(source, text), text, ...(value == null ? {} : { value }) });
// A minimal correct Typst editor: escape what is typed, then decode the same field after the edit.
const escaped = text => text.replace(/[\\[\]{}#$`]|\/(?=\/)/g, char => "\\" + char);
function judge(source, object, fields, overrides = {}) {
  const [first] = fields;
  return classify({ source, format: "typst", target: at(source, object), fields, owners: [],
    edit: (field, offset, text) => text.includes("\n") ? null : source.slice(0, field.from + offset) + escaped(text) + source.slice(field.from + offset),
    reparse: output => {
      const range = { from: first.from, to: first.to + output.length - source.length };
      return [{ ...range, text: output.slice(range.from, range.to), value: output.slice(range.from, range.to).replace(/\\([^\w\s])/g, "$1") }];
    }, ...overrides });
}

test("grammar finds only authored text", () => {
  const cases = [
    ["quarto", '```{r}\n#| label: fig-a\n#| fig-cap: "A `b` plot."\nplot(x)\n```', ["nested", "A ", " plot."]],
    ["quarto", "```{r}\n#| fig-cap: !expr paste(\"a\")\nplot(x)\n```", ["nested"]],
    ["markdown", '![A [b] caption](a.png){width="60%"}', ["nested", "A [b] caption"]],
    ["markdown", "![](a.png)", ["nested", ""]],
    ["markdown", "[^1]: See [@lee, p. 5] for `x`.", ["footnote", "See ", " for ", "."]],
    ["latex", "\\begin{figure}\n\\includegraphics[width=1cm]{a.png}\n\\caption[Short]{Up 5\\% in \\textbf{all} $x$.\\label{fig:a}}\n\\end{figure}",
      ["nested", "Up 5\\% in ", "all", " ", "."]],
    ["typst", '#figure(\n  image("a, [b].png"),\n  caption: [A #emph[curious] figure, @ref.],\n) <fig>', ["nested", "A ", "curious", " figure, ", "."]],
    ["typst", "#table(\n  columns: 2,\n  fill: (x, y) => if x == 0 { red },\n  table.header[H][I],\n  [A], table(columns: 1, [b]),\n  [C $x$], [D],\n)",
      ["nested", "H", "I", "A", "C ", "D"]],
    ["typst", "#context [\n  Now: #counter(heading).get() \\\n]", ["context", "\n  Now: ", " \\\n"]],
    ["typst", "#place(top, dx: 1pt)[\n  #rect(width: 1cm)[Note]\n]", ["place", "\n  ", "Note", "\n"]],
    ["typst", "#place(top, text(size: 8pt)[Computed])", ["place"]],
    ["typst", "https://typst.app/docs", ["bareUrl", "https://typst.app/docs"]],
  ];
  for (const [format, text, expected] of cases) assert.deepEqual(spans(text, format), expected, text);
});
test("code and math hold no authored text, and unknown constructs are unknown", () => {
  for (const [format, text] of [["markdown", "> ```python\n> x\n> ```"], ["markdown", "    code"], ["typst", "$ x $"], ["latex", "\\[ x \\]"]])
    assert.deepEqual(spans(text, format), ["nested"], text);
  for (const [format, text] of [["typst", "#mystery[Text]"], ["typst", "#context text.lang"], ["typst", "#place(top)[a].field"], ["latex", "\\mystery{Text}"], ["markdown", "<div>Text</div>"]])
    assert.equal(spans(text, format), null, text);
});

test("simple inline code owns its literal body and keeps its delimiters protected", () => {
  for (const [format, text, body, delimiter] of [
    ["markdown", "`make test`", "make test", "`"],
    ["quarto", "`{{< meta title >}}`", "{{< meta title >}}", "`"],
    ["typst", "`#print(1)`", "#print(1)", "`"],
    ["latex", String.raw`\verb|lm()|`, "lm()", "|"],
  ]) {
    assert.deepEqual(spans(text, format), ["nested", body]);
    const own = field(text, body);
    const insert = (field, offset, value) => text.slice(0, field.from + offset) + value + text.slice(field.from + offset);
    const literal = { format,
      edit: (field, offset, value) => value.includes("\n") || value.includes(delimiter) ? null : insert(field, offset, value),
      reparse: output => [{ from: own.from, to: output.length - 1, text: output.slice(own.from, -1) }],
    };
    assert.equal(judge(text, text, [own], literal).status, "nested");
    assert.equal(judge(text, text, [field(text, text)], literal).status, "exposed");
    assert.equal(judge(text, text, [own], { ...literal, edit: insert }).status, "unsafe");
  }
});

test("raw attributes and executable or ambiguous code have no authored spans", () => {
  for (const [format, text] of [
    ["markdown", "`<b>x</b>`{=html}"], ["quarto", "`#h(1em)`{=typst}"],
    ["quarto", "`{python} 1 + 2`"], ["markdown", "``extra backticks``"],
    ["typst", "`first\nsecond`"], ["markdown", "`code`\n"],
  ]) assert.deepEqual(spans(text, format), ["nested"], text);
  assert.deepEqual(authored("`x`", "quarto", "", "{=latex}").spans, []);
  assert.deepEqual(authored("`x`", "markdown", "`").spans, []);
  assert.equal(authored(String.raw`\verb|x|y|`, "latex"), null);
});

const figure = '#figure(image("a.png"), caption: [A plain caption])', source = `Before.\n\n${figure}\n\nAfter.`, caption = field(source, "A plain caption");
test("a correctly guarded caption passes and an untouched object has no status", () => {
  assert.deepEqual(judge(source, figure, [caption]), { status: "nested" });
  assert.equal(judge(source, figure, [field(source, "After.")]), null);
});
test("native syntax in a field is exposed", () => {
  assert.equal(judge(source, figure, [field(source, '"a.png"')]).status, "exposed");
  assert.equal(judge(source, figure, [field(source, "caption: [A plain caption]")]).status, "exposed");
  assert.equal(judge(source, figure, [field(source, source)]).status, "exposed", "a field reaching outside the object");
  const quoted = '> ```python\n> print("x")\n> ```';
  assert.equal(judge(quoted, quoted, [field(quoted, 'print("x")')], { format: "markdown" }).status, "exposed");
  const cell = '```{r}\n#| fig-cap: "Caption"\nplot(x)\n```';
  assert.equal(judge(cell, cell, [field(cell, "plot(x)")], { format: "quarto" }).status, "exposed");
  const context = "#context [Now: #counter(heading).get()]";
  assert.equal(judge(context, context, [field(context, "Now: #counter(heading).get()")]).status, "exposed");
});
test("an unknown construct is unproven even when its edits would be safe", () => {
  const call = "#mystery[Text]";
  assert.equal(judge(call, call, [field(call, "Text")]).status, "unproven");
});
test("overlapping owners conflict", () => {
  assert.equal(judge(source, figure, [caption], { owners: [at(source, "plain")] }).status, "conflict");
  assert.equal(judge(source, figure, [caption, field(source, "plain")]).status, "conflict");
});
test("only an exact, correctly decoded escape is decoded", () => {
  const text = "Cost \\$12.";
  assert.deepEqual(judge(text, "\\$", [field(text, "\\$", "$")]), { status: "decoded" });
  assert.equal(judge(text, "\\$", [field(text, "\\$", "x")]).status, "unproven");
});
test("a proven region still fails when an edit is unsafe", () => {
  const raw = (field, offset, text) => source.slice(0, field.from + offset) + text + source.slice(field.from + offset);
  assert.equal(judge(source, figure, [caption], { edit: raw }).reason, "surrounding syntax changed");
  assert.equal(judge(source, figure, [caption], { edit: (...args) => "x" + raw(...args) }).reason, "bytes outside the authored text changed");
  assert.equal(judge(source, figure, [caption], { reparse: () => [] }).reason, "text is no longer editable");
  const thrown = judge(source, figure, [caption], { edit: () => { throw new Error("stale native guard"); } });
  assert.deepEqual([thrown.status, thrown.reason], ["unsafe", "stale native guard"]);
});
test("refusing plain text is reported apart from corruption", () => {
  assert.deepEqual(judge(source, figure, [caption], { edit: () => null }), { status: "refused" });
});
test("a bare URL may sit in longer prose, but in one undecoded field", () => {
  const text = "See https://typst.app/docs now.", url = "https://typst.app/docs";
  assert.deepEqual(judge(text, url, [field(text, text)]), { status: "bareUrl" });
  assert.equal(judge(text, url, [field(text, "See https://typst"), field(text, ".app/docs now.")]).status, "exposed");
  assert.equal(judge(text, url, [field(text, text)], { reparse: () => [field(text, "See ")] }).status, "unsafe");
});

const tabular = (body, columns = "{ll}") => `\\begin{tabular}${columns}\n${body}\n\\end{tabular}`;
const tabulary = String.raw`\begin{tabulary}{\linewidth}{L C R}
\hline
Source & Note & N \\
\hline
Survey & Weighted sample & 2100 \\
\hline
\end{tabulary}`;
test("LaTeX cells split only at separators of the table's own level", () => {
  const cases = [
    [tabulary, ["Source", "Note", "N", "Survey", "Weighted sample", "2100"]],
    [tabular(String.raw`\toprule
{Name} & \textbf{N}\\[2pt]
\cmidrule(lr){1-2}
R\&D & 4 \\*
% a & b \\
\midrule[1pt]
One % x & y \\
 & $a_{1}$ two\\
\bottomrule`, "[t]{@{}lr@{}}"), ["Name", "N", "R\\&D", "4", "One ", " two"]],
    [tabular("{a & b} c & ${x & y}$ d \\\\\n{a} b {c} & {\\&}"), ["{a & b} c", " d", "{a} b {c}", "\\&"]],
    [tabular("a & \\\\\n& b"), ["a", "", "", "b"]],
    [tabular("a \\\\\n [2pt] b", "{>{\\raggedright\\arraybackslash}p{2cm}}"), ["a", "b"]],
    ["\\begin{longtable}{l}\nHead \\\\ \\hline\n\\endhead\nBody~\\cite{a} text \\\\\n\\end{longtable}", ["Head", "Body~", " text"]],
  ];
  for (const [text, expected] of cases) assert.deepEqual(spans(text, "latex"), ["nested", ...expected], text);
});
test("LaTeX tables whose grouping is not certain stay unproven", () => {
  for (const body of [tabular("a & b"), "{a & b \\\\", "a} & b \\\\", "$a & b$ \\\\", "\\multicolumn{2}{c}{a} \\\\", "\\kw n & b \\\\", "{\\kw n} & b \\\\",
    "\\let\\\\\\cr a & b \\\\", "a & b % \\\\", "\\verb|&| & b \\\\", "\\toprule\n[a & b \\\\"]) assert.equal(spans(tabular(body).replace("% \\\\\n", "% \\\\"), "latex"), null, body);
  for (const columns of ["{>{\\raggedright}p{2cm}l}", "{>{$}c<{$}l}"]) assert.equal(spans(tabular("a & b \\\\", columns), "latex"), null, columns);
  assert.equal(authored(tabulary, "latex", "\\renewcommand{\\\\}{x}"), null);
  assert.equal(authored(tabulary, "latex", "\\newcolumntype{L}{>{\\raggedright}p{2cm}}"), null);
  assert.notEqual(authored(tabulary, "latex", "\\newcommand{\\other}{x}"), null);
});
test("LaTeX cell edits are safe only while separators keep their places", () => {
  const raw = (field, offset, text) => tabulary.slice(0, field.from + offset) + text + tabulary.slice(field.from + offset), note = field(tabulary, "Note");
  const latex = { format: "latex",
    edit: (field, offset, text) => raw(field, offset, text.replace(/[\\{}%#&_$]/g, char => char === "\\" ? "\\textbackslash{}" : "\\" + char)),
    reparse: output => {
      const range = { from: note.from, to: note.to + output.length - tabulary.length }, text = output.slice(range.from, range.to);
      return [{ ...range, text, value: text.replace(/\\textbackslash\{\}|\\([^\w\s])/g, (_, char) => char ?? "\\") }];
    } };
  assert.deepEqual(judge(tabulary, tabulary, [note], latex), { status: "nested" });
  for (const covered of ["Source & Note", "\\hline\nSurvey", "2100 \\\\", "{L C R}"])
    assert.equal(judge(tabulary, tabulary, [field(tabulary, covered)], latex).status, "exposed", covered);
  const unsafe = judge(tabulary, tabulary, [note], { ...latex, edit: (field, offset, text) => raw(field, offset, text === "\\" ? "\\\\" : text) });
  assert.equal(unsafe.status, "unsafe");
  for (const text of ["&", "\\", "{", "}", "%", "#x", "$"])
    assert.equal(unsafe.failures.find(failure => failure.text === text)?.reason, "surrounding syntax changed", text);
});

test("independent Quarto caption grammar proves list, block and inline subcaptions", () => {
  const cases = [
    ['#| tbl-cap: "Two tables."\n#| tbl-subcap:\n#|   - "Before"\n#|   - "After"', ["Two tables.", "Before", "After"]],
    ['#| fig-cap: "Two plots."\n#| fig-subcap: ["left", "right"]', ["Two plots.", "left", "right"]],
    ["#| fig-cap: |\n#|   A caption that runs\n#|   across two lines.", ["A caption that runs", "across two lines."]],
    ['#| fig-subcap:\n#|   - "One"\n#|   - \'Two\'', ["One", "Two"]],
    ["#| fig-cap:\n#|   - Scatter\n#|   - Histogram", ["Scatter", "Histogram"]],
    ["#| fig-subcap:\n#|   - Linear fit\n#|   - Log scale", ["Linear fit", "Log scale"]],
  ];
  for (const newline of ["\n", "\r\n"]) for (const [options, expected] of cases) {
    const source = ('```{r}\n#| label: fig-pair\n' + options + '\n#| layout-ncol: 2\nplot(x)\n```').replaceAll("\n", newline);
    assert.deepEqual(spans(source, "quarto"), ["nested", ...expected]);
    for (const word of expected) {
      const owned = field(source, word);
      const result = classify({ source, format: "quarto", target: { from: 0, to: source.length }, fields: [owned], owners: [],
        edit: (field, offset, text) => text === "Plain" ? source.slice(0, field.from + offset) + text + source.slice(field.from + offset) : null,
        reparse: output => [{ ...owned, to: owned.to + output.length - source.length, text: output.slice(owned.from, owned.to + output.length - source.length) }],
      });
      assert.deepEqual(result, { status: "nested" }, word);
    }
  }
});
test("caption proof excludes YAML keys, delimiters, controls and manuscript code", () => {
  const source = '```{r}\n#| fig-subcap: ["Left", "Right"]\n#| layout-ncol: 2\nplot(x)\n```';
  for (const exposed of ["fig-subcap", '["Left", "Right"]', "layout-ncol: 2", "plot(x)"]) {
    const result = classify({ source, format: "quarto", target: { from: 0, to: source.length }, fields: [field(source, exposed)], owners: [], edit: () => null, reparse: () => [] });
    assert.equal(result.status, "exposed", exposed);
  }
  for (const options of [
    '#| title:\n#|   - "Secret"', '#| code-summary: |\n#|   Secret', '#| unknown-cap: ["Secret"]',
    '#| fig-subcap: ["Secret", compute()]', '#| fig-subcap: ["Secret",]', '#| fig-subcap: ["Secret" "Other"]',
    '#| fig-subcap:\n#|   - &anchor Secret', '#| fig-subcap:\n#|   - *alias', '#| fig-subcap:\n#|   - !tag Secret',
    '#| fig-subcap:\n#|   - {name: Secret}', '#| fig-subcap:\n#|   - name: Secret', '#| fig-subcap:\n#|   - true',
    '#| fig-subcap:\n#|   - 2024', '#| fig-subcap:\n#|   - "Secret\\u0041"', '#| fig-cap: |2\n#|   Secret',
    '#| fig-cap: |\n#|     Secret', '#| fig-cap:"Secret"',
  ]) assert.deepEqual(spans('```{r}\n' + options + '\nplot(x)\n```', "quarto"), ["nested"], options);
});

test("only direct leading literal algorithm captions are independently authored", () => {
  for (const pseudocode of [String.raw`\begin{algorithmic}[1]
\State $x \leftarrow 0$
\Statex \textit{Phase two}
\end{algorithmic}`, String.raw`\begin{algorithmic}[1]
\STATE $c \leftarrow 0$
\FOR{$i = 1$ to $n$}\STATE $c \leftarrow c + 1$\ENDFOR
\RETURN $c$
\end{algorithmic}`]) {
    for (const placement of ["", "[htbp]"]) {
      const source = `\\begin{algorithm}${placement}\n\\caption[Short heading]{Count positives}\\label{alg:count}\n${pseudocode}\n\\end{algorithm}`;
      assert.deepEqual(spans(source, "latex"), ["nested", "Count positives"]);
      const caption = field(source, "Count positives");
      const result = classify({ source, format: "latex", target: { from: 0, to: source.length }, fields: [caption], owners: [],
        edit: (field, offset, text) => text === "Plain" ? source.slice(0, field.from + offset) + text + source.slice(field.from + offset) : null,
        reparse: output => { const range = { from: caption.from, to: caption.to + output.length - source.length }; return [{ ...range, text: output.slice(range.from, range.to) }]; } });
      assert.equal(result.status, "nested");
      for (const denied of ["Short heading", "alg:count", "Phase two", "$c", "\\STATE"]) {
        if (!source.includes(denied)) continue;
        assert.equal(classify({ source, format: "latex", target: { from: 0, to: source.length }, fields: [field(source, denied)], owners: [], edit: () => null, reparse: () => [] }).status, "exposed", denied);
      }
    }
  }
});
test("algorithm caption permission never reaches body, labels or later captions", () => {
  for (const source of [
    String.raw`\begin{algorithm}\begin{algorithmic}\caption{Hidden caption}\end{algorithmic}\end{algorithm}`,
    String.raw`\begin{algorithm}\label{\caption{Hidden caption}}\end{algorithm}`,
    String.raw`\begin{algorithm}\State \caption{Hidden caption}\end{algorithm}`,
    String.raw`\begin{algorithm}Program text. \caption{Hidden caption}\end{algorithm}`,
    String.raw`\begin{algorithm}[Broken \caption{Hidden caption}\end{algorithm}`,
  ]) assert.deepEqual(spans(source, "latex"), ["nested"], source);
  const source = String.raw`\begin{algorithm}\caption{Allowed title}\begin{algorithmic}\State \caption{Hidden caption}\end{algorithmic}\label{Hidden label}\caption{Later caption}\end{algorithm}`;
  assert.deepEqual(spans(source, "latex"), ["nested", "Allowed title"]);
  for (const denied of ["Hidden caption", "Hidden label", "Later caption"]) assert.equal(classify({ source, format: "latex", target: { from: 0, to: source.length }, fields: [field(source, denied)], owners: [], edit: () => null, reparse: () => [] }).status, "exposed");
});
test("labels embedded in the leading caption remain protected", () => {
  const source = String.raw`\begin{algorithm}\caption{Visible title\label{Hidden label}}\end{algorithm}`;
  assert.deepEqual(spans(source, "latex"), ["nested", "Visible title"]);
  assert.equal(classify({ source, format: "latex", target: { from: 0, to: source.length }, fields: [field(source, "Hidden label")], owners: [], edit: () => null, reparse: () => [] }).status, "exposed");
});

test("literal inline notes prove unambiguous prose without delimiters or native objects", () => {
  for (const format of ["markdown", "quarto"]) {
    assert.deepEqual(spans("^[Plain, @key with `code` and $x$.]", format),
      ["footnote", "Plain, ", " with ", " and ", "."]);
    for (const text of ["^[]", "^[Unclosed", "^[Text]{#id}", "^[Nested [unclear]]", "^[a\nb]", "^[**Bold**]", "^[_soft_]"]) assert.equal(authored(text, format), null, text);
    assert.deepEqual(spans("^[`code` @key]", format), ["footnote", " "]);
  }
});
