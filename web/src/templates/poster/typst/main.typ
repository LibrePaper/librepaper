// An A0 conference poster: a title banner, two columns of titled blocks,
// a results table with a native chart and a contact footer.
// Edit the title, author and affiliation below, then the blocks.
//
// Paper size: change `paper` in the page setting below (A0 is portrait
// 841 mm x 1189 mm). For another size, scale the font sizes to match. The
// columns fill the space between the banner and the footer.

#let title = "{{title}}"
#let author = "{{author}}"
#let affiliation = [Department of Economics, University Name]

#let navy = rgb("#1f4e79")
#let tint = navy.lighten(93%)
#let banner-text = rgb("#d6e2ee")

// Titled block. Use: #block-titled("Motivation")[ text ]
#let block-titled(title, body) = block(width: 100%, breakable: false, stack(
  dir: ttb,
  block(width: 100%, fill: navy, inset: (x: 30pt, y: 22pt),
    text(size: 56pt, weight: "bold", fill: white)[#title]),
  block(width: 100%, fill: tint, inset: (x: 30pt, y: 28pt), body),
))

// Chart helpers. Values are on a 0 to 0.065 scale, drawn 280 cm per unit.
// Use: #ypos(0.042) gives the height of an estimate from the chart top.
#let ypos(v) = (0.065 - v) * 280cm
// Use: #vspan(0.0204, 0.0636) gives the length of an interval.
#let vspan(lo, hi) = (hi - lo) * 280cm
// Use: #interval(10cm, 0.042, 0.0204, 0.0636) draws a point with its interval.
#let interval(x, est, lo, hi) = {
  place(top + left, dx: x, dy: ypos(hi), line(end: (0pt, vspan(lo, hi)), stroke: 3pt + navy))
  place(top + left, dx: x - 0.6cm, dy: ypos(hi), line(end: (1.2cm, 0pt), stroke: 3pt + navy))
  place(top + left, dx: x - 0.6cm, dy: ypos(lo), line(end: (1.2cm, 0pt), stroke: 3pt + navy))
  place(top + left, dx: x - 0.35cm, dy: ypos(est) - 0.35cm, circle(radius: 0.35cm, fill: navy))
}
// Use: #tick-label(10cm, "Baseline") puts a label under the x-axis.
#let tick-label(x, s) = place(top + left, dx: x - 3cm, dy: ypos(0) + 0.9cm,
  box(width: 6cm, align(center, text(size: 34pt)[#s])))

#set document(title: title, author: author)
#set page(paper: "a0", margin: 40mm)
#set text(font: "Libertinus Serif", size: 41pt, lang: "en")
#set par(justify: true, leading: 0.6em)
#set list(indent: 0.6em, body-indent: 0.6em, spacing: 1.1em)

// Title banner across the full width.
#block(width: 100%, fill: navy, inset: (x: 40pt, y: 40pt))[
  #text(size: 96pt, weight: "bold", fill: white)[#title]
  #v(30pt)
  #text(size: 48pt, fill: white)[#author]
  #v(12pt)
  #text(size: 36pt, fill: banner-text)[#affiliation]
]

#v(36pt)

#block(height: 1fr, grid(
  columns: (1fr, 1fr),
  rows: 1fr,
  column-gutter: 30mm,
  // Left column.
  block(height: 100%, stack(
    dir: ttb,
    spacing: 1fr,
    block-titled("Motivation")[
      Survey response rates have fallen for two decades. Low response makes
      estimates sensitive to who answers, and the usual corrections rest on
      strong assumptions.

      Our question is how far a survey can be corrected with administrative
      records when we accept weaker assumptions.

      - Response is selective, so the raw mean is biased.
      - Administrative records cover everyone but are thin.
      - Bounds replace a point claim when the response model is uncertain.
    ],
    block-titled("Data")[
      We link two sources at the household level.

      - *Administrative records:* complete for every household, but coarse on
        income.
      - *Survey panel:* rich covariates, but response is selective.

      Only households present in both sources enter the analysis.
    ],
    block-titled("Method")[
      We reweight the survey to match known population totals. Each respondent
      gets an inverse probability weight, and the estimator is

      $ hat(mu)_w = (sum_i R_i w_i Y_i) / (sum_i R_i w_i), quad w_i = 1 / hat(pi)_i $

      Here $R_i$ indicates response and $hat(pi)_i$ is the estimated response
      probability for unit $i$.

      When the response model is uncertain, we report bounds instead:

      - fit the response model on the linked records;
      - trim extreme weights before estimation;
      - widen the bounds as the response model is relaxed.
    ],
  )),
  // Right column.
  block(height: 100%, stack(
    dir: ttb,
    spacing: 1fr,
    block-titled("Results")[
      Three specifications, same outcome. The table reports each estimate
      with its standard error.

      #align(center)[
        #table(
          columns: (2fr, 1fr, 1fr),
          align: (left, center, center),
          stroke: none,
          inset: 12pt,
          table.hline(stroke: 1.5pt + navy),
          table.header[*Specification*][*Estimate*][*Std. error*],
          table.hline(stroke: 0.6pt + navy),
          [Baseline], [0.042], [0.011],
          [Reweighted], [0.037], [0.013],
          [Bounded], [0.029], [0.015],
          table.hline(stroke: 1.5pt + navy),
        )
      ]

      #v(0.6em)

      #align(center)[
        #box(width: 34cm, height: 20.5cm)[
          #for (v, lab) in ((0.0, "0.00"), (0.02, "0.02"), (0.04, "0.04"), (0.06, "0.06")) {
            place(top + left, dx: 3.5cm, dy: ypos(v), line(end: (30.5cm, 0pt), stroke: 0.6pt + luma(180)))
            place(top + left, dx: 0cm, dy: ypos(v) - 0.6em, text(size: 32pt, fill: luma(90))[#lab])
          }
          #interval(10cm, 0.042, 0.02044, 0.06356)
          #interval(19cm, 0.037, 0.01152, 0.06248)
          #interval(28cm, 0.029, -0.0004, 0.0584)
          #tick-label(10cm, [Baseline])
          #tick-label(19cm, [Reweighted])
          #tick-label(28cm, [Bounded])
        ]
      ]

      #text(size: 32pt)[Points are estimates. Bars show 95% intervals
      (estimate ± 1.96 SE).]

      - The sign holds in all three specifications.
      - Magnitudes shrink once the bounds are imposed.
    ],
    block-titled("Conclusions")[
      - The main estimate is stable under reweighting.
      - Weaker assumptions widen the interval but keep the sign of the estimate.
      - Response data should come with a sensitivity analysis.
    ],
    block-titled("References")[
      - Efron, B. (1979). Bootstrap methods: another look at the jackknife.
        _The Annals of Statistics_, 7(1), 1--26.
      - Rubin, D. B. (1974). Estimating causal effects of treatments in
        randomized and nonrandomized studies. _Journal of Educational
        Psychology_, 66(5), 688--701.
    ],
  )),
))

#v(24pt)

// Thin footer with contact details.
#line(length: 100%, stroke: 1.5pt + navy)
#v(10pt)
#text(size: 30pt, fill: navy)[Contact: author\@example.org #h(1fr) Code and data: available on request]
