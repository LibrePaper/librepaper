#import "common.typ": *
#show: setup

#let w = 290pt

#align(center, stack(dir: ttb,
  source(w, auto, tint, 0.75pt + brand, "cloud", brand, "LibrePaper directory", "On the server", lp-tree, [Shared with collaborators]),
  v(10pt),
  source(w, auto, neutral, 0.75pt + border, "laptop", muted, "Run directory", "On your computer", run-tree, [Stored locally]),
  box(width: w, height: 34pt, {
    place(center + horizon, arrow(len: 22pt))
    place(center + horizon, dx: 62pt, small[Copied and linked])
  }),
  env-card(w),
  box(height: 28pt, align(center + horizon, arrow(len: 22pt))),
  outputs,
))
