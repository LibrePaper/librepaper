#import "common.typ": *
#show: setup

#diagram(
  spacing: (32pt, 14pt),
  card((0, 0), [Preview], [Auto or Compile Now]),
  card((1, 0), [Coordinator], [Queue previews]),
  card((2, 0), [Isolated frame], [HTML or PDF]),
  card((0, 1), [Run], [Captured source], fill: rgb("#f3f4f3"), stroke: 0.8pt + border),
  card((1, 1), [Local build], [Author's machine], fill: rgb("#f3f4f3"), stroke: 0.8pt + border),
  card((2, 1), [Saved results], [Output and logs], fill: rgb("#f3f4f3"), stroke: 0.8pt + border),
  card((0, 2), [Export], [Captured source], fill: rgb("#f3f4f3"), stroke: 0.8pt + border),
  card((1, 2), [Renderer], [Requested format], fill: rgb("#f3f4f3"), stroke: 0.8pt + border),
  card((2, 2), [Download], [Finished file], fill: rgb("#f3f4f3"), stroke: 0.8pt + border),
  arrow((0, 0), (1, 0)),
  arrow((1, 0), (2, 0)),
  arrow((0, 1), (1, 1)),
  arrow((1, 1), (2, 1)),
  arrow((0, 2), (1, 2)),
  arrow((1, 2), (2, 2)),
)
