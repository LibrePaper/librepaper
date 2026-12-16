export const samples = {
  latex: {
    name: "example.tex",
    source: String.raw`\documentclass{article}
\usepackage{amsmath,amsthm,graphicx}
\newtheorem{assumption}{Assumption}
\newcommand{\finding}[1]{\textbf{Main finding.} #1}
\begin{document}
\section*{Treatment effects under partial compliance}
Alex Morgan and Sam Rivera

We study how assignment affects outcomes when some participants do not comply with treatment. The paper combines a transparent identifying assumption, a compact estimand, and a small simulation to illustrate the resulting uncertainty.

\section{Identification}

We estimate the {\bf average treatment effect} under the independence assumption below. Following \cite{smith2020}, we report the contrast $Y(1) - Y(0)$ and show how estimates vary across specifications. Lists, theorem-like environments, display equations, and figures remain editable as structured content.

\begin{assumption}[Independence]
Suppose outcomes are independent across units. Treatment assignment is independent of potential outcomes conditional on observed covariates.
\begin{enumerate}
\item The covariates are measured before treatment.
\item Every unit has a positive probability of receiving either treatment.
\end{enumerate}
\end{assumption}

\begin{equation}
\tau = E[Y(1) - Y(0)]
\label{eq:ate}
\end{equation}

The figure below summarizes the estimates. The interval excludes zero in the primary specification and remains similar across the two sensitivity checks.

\begin{figure}[ht]
\centering
\includegraphics[width=.78\linewidth]{effects.svg}
\caption{Estimated average treatment effects with 95 percent confidence intervals.}
\label{fig:effects}
\end{figure}

\finding{The estimated effect is positive across all three specifications.}

\section{Conclusion}

The example keeps the authored source close at hand while presenting familiar document structure. The native source panel lets you inspect or edit the LaTeX directly, then explicitly apply those changes.
\end{document}`,
  },
  typst: {
    name: "example.typ",
    source: String.raw`#set document(title: "Treatment effects under partial compliance", author: "Alex Morgan and Sam Rivera")
#set heading(numbering: "1.")
#set text(font: "Libertinus Serif", size: 11pt)
#let finding(body) = [*Main finding.* #body]
#let assumption(title, body) = block[
  #set text(weight: "bold")
  Assumption: #title
  #body
]

= Treatment effects under partial compliance
Alex Morgan and Sam Rivera

We study how assignment affects outcomes when some participants do not comply with treatment. The paper combines a transparent identifying assumption, a compact estimand, and a small simulation to illustrate the resulting uncertainty.

= Identification

We estimate the *average treatment effect* under the independence assumption below. Following @smith2020, we report the contrast $Y(1) - Y(0)$ and show how estimates vary across specifications. Lists, theorem-like environments, display equations, and figures remain editable as structured content.

#assumption[Independence][
  Suppose outcomes are independent across units. Treatment assignment is independent of potential outcomes conditional on observed covariates.
  + The covariates are measured before treatment.
  + Every unit has a positive probability of receiving either treatment.
]

$
tau &= E[Y(1) - Y(0)] \
    &= E[Y(1)] - E[Y(0)]
$

Figure @fig-effects summarizes the estimates. The interval excludes zero in the primary specification and remains similar across the two sensitivity checks.

#figure(image("effects.svg", width: 78%), caption: [Estimated average treatment effects with 95% confidence intervals.]) <fig-effects>

#finding[The estimated effect is positive across all three specifications.]

= Conclusion

The example keeps the authored source close at hand while presenting familiar document structure. The native source panel lets you inspect or edit the Typst directly, then explicitly apply those changes.`
  },
};
