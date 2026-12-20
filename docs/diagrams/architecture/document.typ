#import "common.typ": *
#show: setup

#diagram(
  spacing: (28pt, 12pt),
  card((0, 0), [File contents], [File ID → text]),
  card((0, 1), [File names], [File ID → name]),
  card((0, 2), [Figures], [Name → fingerprint]),
  card((1, 0), [file-7 → “Intro”], [Text stays with the ID], fill: rgb("#f3f4f3"), stroke: 0.8pt + border),
  card((1, 1), [file-7 → intro.md], [Original name], fill: rgb("#f3f4f3"), stroke: 0.8pt + border),
  card((2, 1), [file-7 → opening.md], [Same ID, new name], fill: tint, stroke: 0.8pt + brand),
  card((1, 2), [figure.png → d9a…], [Content fingerprint], fill: rgb("#f3f4f3"), stroke: 0.8pt + border),
  card((2, 2), [File storage], [One copy of the figure]),
  arrow((0, 0), (1, 0)),
  arrow((0, 1), (1, 1)),
  arrow((1, 1), (2, 1)),
  arrow((0, 2), (1, 2)),
  arrow((1, 2), (2, 2)),
)
