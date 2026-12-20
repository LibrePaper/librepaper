#import "common.typ": *
#show: setup

#diagram(
  spacing: (60pt, 26pt),
  node((0, 0), width: 92pt, height: 32pt, corner-radius: 5pt, fill: tint, stroke: 0.8pt + brand, inset: 4pt, align(center)[*Alice*]),
  node((1, 0), width: 112pt, height: 32pt, corner-radius: 5pt, fill: rgb("#f3f4f3"), stroke: 0.8pt + border, inset: 4pt, align(center)[LibrePaper server]),
  node((2, 0), width: 92pt, height: 32pt, corner-radius: 5pt, fill: tint, stroke: 0.8pt + brand, inset: 4pt, align(center)[*Bob*]),
  edge((0, 0.5), (0, 7.0), "-", stroke: (dash: "dashed", paint: border)),
  edge((1, 0.5), (1, 7.0), "-", stroke: (dash: "dashed", paint: border)),
  edge((2, 0.5), (2, 7.0), "-", stroke: (dash: "dashed", paint: border)),
  node((0, 1), [Edits paragraph 1 offline], fill: tint, inset: 4pt, corner-radius: 4pt),
  edge((2, 2), (1, 2), "->", label-side: right, label: [Sends edit to paragraph 2], stroke: 0.8pt + brand),
  edge((0, 3), (1, 3), "->", label: [Reconnects and compares edits], stroke: 0.8pt + brand),
  edge((1, 4), (0, 4), "->", label-side: right, label: [Sends edit to paragraph 2], stroke: 0.8pt + muted),
  edge((0, 5), (1, 5), "->", label: [Sends edit to paragraph 1], stroke: 0.8pt + brand),
  edge((1, 6), (2, 6), "->", label: [Sends edit to paragraph 1], stroke: 0.8pt + muted),
  edge((1, 7), (0, 7), "->", label-side: right, label: [Confirms edits saved], stroke: 0.8pt + muted),
)
