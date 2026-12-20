#import "@preview/fletcher:0.5.8" as fletcher: diagram, node, edge

#let setup(body) = {
  set page(width: auto, height: auto, margin: 6pt, fill: white)
  set text(font: "Inter", size: 10pt, fill: rgb("#1a211e"))
  body
}

#let brand = rgb("#2b5748")
#let tint = rgb("#eef3f0")
#let border = rgb("#d7dad8")
#let muted = rgb("#5f6563")

#let card(pos, title, subtitle, fill: tint, stroke: 0.8pt + brand) = node(pos, width: 124pt, height: 42pt, corner-radius: 6pt, fill: fill, stroke: stroke, inset: 5pt, align(center + horizon)[
  #text(weight: "bold", size: 11pt)[#title] \
  #text(size: 9pt, fill: muted)[#subtitle]
])

#let arrow(a, b) = edge(a, b, "->", stroke: 0.8pt + muted)
