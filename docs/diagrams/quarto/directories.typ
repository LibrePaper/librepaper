#import "common.typ": *
#show: setup

#let cw = 244pt
#let ch = 168pt
#let arrow-cell(label) = box(width: cw, height: 30pt, {
  place(center + horizon, arrow())
  place(center + horizon, dx: 34pt, small(label))
})

#align(center, stack(dir: ttb,
  grid(columns: (cw, cw), column-gutter: 20pt,
    source(cw, ch, tint, 0.75pt + brand, "cloud", brand, "LibrePaper directory", "On the server", lp-tree, [Shared with collaborators]),
    source(cw, ch, neutral, 0.75pt + border, "laptop", muted, "Run directory", "On your computer", run-tree, [Stored locally]),
  ),
  grid(columns: (cw, cw), column-gutter: 20pt, arrow-cell("Copied"), arrow-cell("Linked")),
  env-card(2 * cw + 20pt),
  box(height: 28pt, align(center + horizon, arrow(len: 22pt))),
  outputs,
))
