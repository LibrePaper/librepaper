// Each unit includes a heading, rich and plain prose, a list and a table.
// Unique markers let both browser drivers locate the same text after edits.
export function unit(format, n) {
  const bold = format === "latex" ? `\\textbf{bold ${n}}` : ["typst", "org"].includes(format) ? `*bold ${n}*` : `**bold ${n}**`;
  const heading = format === "latex" ? `\\section{Section ${n}}` : format === "typst" ? `= Section ${n}`
    : format === "org" ? `* Section ${n}` : `## Section ${n}`;
  const detail = format === "org" ? `, code ~x_${n}~` : `, math $x_${n}^2 + y$`;
  const prose = `Paragraph ${n} opens here with prose${detail} and ${bold} text that keeps going.`;
  const plain = `Plain ${n} stays here as ordinary text.`;
  const list = format === "latex" ? `\\begin{itemize}\n\\item First item ${n}\n\\item Second item ${n}\n\\end{itemize}` : `- First item ${n}\n- Second item ${n}`;
  const table = format === "latex" ? `\\begin{tabular}{lr}\nGroup & Mean \\\\\nA${n} & 1.0 \\\\\n\\end{tabular}`
    : format === "typst" ? `#table(columns: 2, [Group], [Mean], [A${n}], [1.0])`
      : format === "org" ? `| Group | Mean |\n|-------+------|\n| A${n} | 1.0 |`
        : `| Group | Mean |\n| --- | ---: |\n| A${n} | 1.0 |`;
  return [heading, prose, plain, list, table].join("\n\n");
}

/// A document of at least `bytes` characters (ASCII, so bytes too).
export function buildDocument(format, bytes) {
  const head = format === "latex" ? "\\documentclass{article}\n\\begin{document}\n" : format === "quarto" ? '---\ntitle: "Typing bench"\n---\n\n' : "";
  const foot = format === "latex" ? "\n\\end{document}\n" : "\n";
  let body = "";
  let paragraphs = 0;
  do {
    paragraphs += 1;
    body += (paragraphs > 1 ? "\n\n" : "") + unit(format, paragraphs);
  } while (head.length + body.length + foot.length < bytes);
  return { source: head + body + foot, paragraphs, format };
}

/** Targets and rendered formula count for the shared dense workload. */
export function workloadTargets({ paragraphs, format }) {
  const middle = Math.ceil(paragraphs / 2);
  return { middle, formulas: format === "org" ? 0 : paragraphs, markers: {
    "plain-interior": `Plain ${middle} stays here as ordinary`,
    "rich-marker": `Paragraph ${middle} opens`,
  } };
}
