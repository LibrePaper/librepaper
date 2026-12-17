import { readFile } from "node:fs/promises";

const refs = `@article{smith2020,
  author = {Smith, Jordan},
  title = {Treatment Effects},
  journal = {Journal of Examples},
  year = {2020}
}
`;

export function writingSource(format, variant = "custom") {
  if (format === "latex") return String.raw`\documentclass{article}
\usepackage{amsthm}
\usepackage{graphicx}
\newtheorem{assumption}{Assumption}
\title{A Writing Session}
\author{Alex Morgan}
\begin{document}
\maketitle
\section{Background}
This section provides context for the study.

\section{Identification}
We estimate the \textbf{average effect}
using \cite{smith2020}.
\begin{assumption}[Independence]
Suppose that $X$ is observed.
\begin{enumerate}
\item Units are independent.
\item Treatment is random.
\end{enumerate}
\end{assumption}
\begin{equation}
y = x + 1
\end{equation}
\begin{figure}
\includegraphics{effects.png}
\caption{Estimated effects.}
\end{figure}
\section{Conclusion}
These results clarify the design.
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`;

  if (format !== "typst") throw new Error(`Unsupported writing fixture format: ${format}`);
  const body = variant === "duplicate"
    ? `#let assumption(title, body) = block[For #title: #body #body]`
    : variant === "builtin" ? "" : "#let assumption(title, body) = block[For #title: #body]";
  const container = variant === "builtin"
    ? `#block[\n  *Assumption (Independence).* Suppose that $X$ is observed.\n  + Units are independent.\n  + Treatment is random.\n]`
    : `${variant === "protected-peer" ? "Suppose that $X$ is observed.\n\n" : ""}#assumption[Independence][\n  Suppose that $X$ is ${variant === "protected-peer" ? "measured" : "observed"}.\n  + Units are independent.\n  + Treatment is random.\n]`;
  return `#set document(title: "A Writing Session", author: "Alex Morgan")\n${body}\n= Background\nThis section provides context for the study.\n\n= Identification\nWe estimate the *average effect*\nusing @smith2020.\n${container}\n$\n  y &= x + 1 \\\n    &= 2\n$ <eq-model>\n#figure(image("effects.png"), caption: [Estimated effects.])\n\n= Conclusion\nThese results clarify the design.\n\n#bibliography("refs.bib")\n`;
}

/** Publish the complete tutorial-like project through the deployment API. */
export async function publishWriting(deployment, format, variant = "custom") {
  const ext = format === "latex" ? "tex" : format === "typst" ? "typ" : null;
  if (!ext) throw new Error(`Unsupported writing fixture format: ${format}`);
  const source = writingSource(format, variant);
  const main = `main.${ext}`;
  const image = await readFile(new URL("../../web/src/assets/simulation.png", import.meta.url));
  const form = new FormData();
  form.set("title", `Writing session ${format} ${variant}`);
  form.set("main", main);
  form.append("file", new Blob([source]), main);
  form.append("file", new Blob([refs]), "refs.bib");
  form.append("file", new Blob([image], { type: "image/png" }), "effects.png");
  const response = await fetch(new URL("/api/documents", deployment.base), {
    method: "POST",
    headers: { cookie: deployment.cookie, "x-librepaper-client": "1" },
    body: form,
  });
  const published = await response.json();
  if (response.status !== 201) throw new Error(`publish writing ${format}/${variant}: ${JSON.stringify(published)}`);
  return { slug: published.slug, source };
}
