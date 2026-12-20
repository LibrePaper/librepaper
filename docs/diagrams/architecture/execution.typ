#import "common.typ": *
#show: setup

#diagram(
  spacing: (165pt, 30pt),
  card((0, 1), [Browser], [Editing and typesetting]),
  card((1, 0), [Preview], [Isolated from the app], fill: rgb("#f3f4f3"), stroke: 0.8pt + border),
  card((1, 1), [LibrePaper server], [Permissions and storage], fill: rgb("#f3f4f3"), stroke: 0.8pt + border),
  card((1, 2), [Desktop], [Local tools]),
  edge((0, 1), (1, 0), "->", label: [HTML or PDF], label-sep: 12pt, stroke: 0.8pt + brand),
  edge((0, 1), (1, 1), "<->", label: [Document updates], stroke: 0.8pt + brand),
  edge((0, 1), (1, 2), "<->", label: [Local builds], label-sep: 12pt, label-side: right, stroke: 0.8pt + brand),
)
