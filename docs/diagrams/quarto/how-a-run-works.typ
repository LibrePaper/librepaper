#import "@preview/fletcher:0.5.8" as fletcher: diagram, node, edge
#set page(width: auto, height: auto, margin: 6pt, fill: none)
#set text(font: "Inter", size: 12pt, fill: rgb("#1a211e"))
#set raw(theme: none)
#show raw: set text(size: 10.5pt)

#let brand = rgb("#2b5748")
#let tint = rgb("#eef3f0")
#let neutral = rgb("#f3f4f3")
#let border = rgb("#d7dad8")
#let muted = rgb("#5f6563")
#let ink = rgb("#1a211e")
#let small(body) = text(size: 10.5pt, fill: muted, body)

#let panel(title, where, files, note: none) = align(left, block(width: 190pt, {
  text(weight: "bold", title)
  linebreak()
  small(where)
  v(6pt)
  files.map(f => raw(f)).join(linebreak())
  if note != none { v(6pt); text(size: 10.5pt, weight: "medium", fill: brand, note) }
}))

#diagram(
  spacing: (28pt, 40pt),
  node-inset: 12pt,
  node-corner-radius: 6pt,
  node((0, 0), panel("LibrePaper directory", "on the server", ("sections/paper.qmd", "figures/map.png"), note: [Everyone you invite can read it.]),
    fill: tint, stroke: 0.8pt + brand, name: <lp>),
  node((1, 0), panel("Run directory", "on your computer", ("data/survey.csv", "R/helpers.R"), note: [Your code runs here.]),
    fill: neutral, stroke: 0.8pt + border, name: <run>),
  node((0.5, 1), align(left, block(width: 320pt, {
    text(weight: "bold")[What Quarto sees]
    v(6pt)
    grid(columns: 2, column-gutter: 24pt, row-gutter: 5pt,
      raw("sections/paper.qmd"), raw("data/survey.csv"),
      raw("figures/map.png"), raw("R/helpers.R"))
  })), fill: neutral, stroke: 0.8pt + border, name: <q>),
  edge(<lp>, <q>, "-|>", label: small[copied], label-side: right, stroke: 0.8pt + brand),
  edge(<run>, <q>, "-|>", label: small[linked], label-side: left, stroke: 0.8pt + muted),
)
