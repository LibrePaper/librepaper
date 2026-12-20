#import "common.typ": *
#show: setup

#diagram(
  spacing: (60pt, 26pt),
  node((0, 0), width: 92pt, height: 32pt, corner-radius: 5pt, fill: tint, stroke: 0.8pt + brand, inset: 4pt, align(center)[Client A]),
  node((1, 0), width: 112pt, height: 32pt, corner-radius: 5pt, fill: rgb("#f3f4f3"), stroke: 0.8pt + border, inset: 4pt, align(center)[Room server]),
  node((2, 0), width: 92pt, height: 32pt, corner-radius: 5pt, fill: tint, stroke: 0.8pt + brand, inset: 4pt, align(center)[Client B]),
  edge((0, 0.5), (0, 7.0), "-", stroke: (dash: "dashed", paint: border)),
  edge((1, 0.5), (1, 7.0), "-", stroke: (dash: "dashed", paint: border)),
  edge((2, 0.5), (2, 7.0), "-", stroke: (dash: "dashed", paint: border)),
  node((0, 1), [Offline edit A], fill: tint, inset: 4pt, corner-radius: 4pt),
  edge((2, 2), (1, 2), "->", label-side: right, label: [doc-update · B], stroke: 0.8pt + brand),
  edge((0, 3), (1, 3), "->", label: [doc-open · vector], stroke: 0.8pt + brand),
  edge((1, 4), (0, 4), "->", label-side: right, label: [doc-state · includes B], stroke: 0.8pt + muted),
  edge((0, 5), (1, 5), "->", label: [doc-update · A], stroke: 0.8pt + brand),
  edge((1, 6), (2, 6), "->", label: [doc-update · relay A], stroke: 0.8pt + muted),
  edge((1, 7), (0, 7), "->", label-side: right, label: [doc-durable · covers A], stroke: 0.8pt + muted),
)
