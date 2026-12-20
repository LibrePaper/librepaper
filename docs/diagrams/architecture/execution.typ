#import "common.typ": *
#show: setup

#diagram(
  spacing: (165pt, 30pt),
  card((0, 1), [Browser], [Editor and Wasm workers]),
  card((1, 0), [Isolated frame], [Separate origin], fill: rgb("#f3f4f3"), stroke: 0.8pt + border),
  card((1, 1), [Server], [Permissions and storage], fill: rgb("#f3f4f3"), stroke: 0.8pt + border),
  card((1, 2), [Desktop], [Local build tools]),
  edge((0, 1), (1, 0), "->", label: [HTML or PDF], label-sep: 12pt, stroke: 0.8pt + brand),
  edge((0, 1), (1, 1), "<->", label: [Room protocol], stroke: 0.8pt + brand),
  edge((0, 1), (1, 2), "<->", label: [Local builds], label-sep: 12pt, label-side: right, stroke: 0.8pt + brand),
)
