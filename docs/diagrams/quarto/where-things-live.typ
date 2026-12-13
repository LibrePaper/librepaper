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

#let panel(label, accent, title, where, body) = align(left, block(width: 200pt, height: 112pt, {
  text(size: 9pt, weight: "medium", fill: accent, tracking: 0.6pt, upper(label))
  v(3pt)
  text(weight: "bold", title)
  linebreak()
  small(where)
  v(6pt)
  body
}))

#diagram(
  spacing: (28pt, 0pt),
  node-inset: 10pt,
  node-corner-radius: 6pt,
  node-stroke: 0.8pt + border,
  node((0, 0), panel("Shared", brand, "LibrePaper directory", "on the server", [
    #raw(".qmd") #h(4pt) #raw(".bib") #h(4pt) #raw("_quarto.yml") \
    #v(2pt)
    Everyone you invite can read it.
  ]), fill: tint, stroke: 0.8pt + brand, corner-radius: 6pt, inset: 12pt),
  node((1, 0), panel("Private", muted, "Run directory", "on your computer", [
    data and scripts \
    #v(2pt)
    Your code runs here.
  ]), fill: neutral, stroke: 0.8pt + border, corner-radius: 6pt, inset: 12pt),
)
