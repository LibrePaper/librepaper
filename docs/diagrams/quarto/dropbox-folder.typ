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

#let rh = 20pt   // row height
#let ind = 18pt  // indent per level
#let items = (
  (0, "harvest/", true), (1, "R/", true), (2, "helpers.R", false),
  (1, "data/", true), (2, "survey.csv", false),
  (1, "figures/", true), (2, "map.png", false),
)
#let ln(x1, y1, x2, y2) = place(top + left, line(start: (x1, y1), end: (x2, y2), stroke: 0.8pt + border))

#block(inset: 4pt, align(left, {
  small[Dropbox/harvest (each coauthor's copy)]
  v(8pt)
  box(width: 200pt, height: items.len() * rh, {
    for (i, it) in items.enumerate() {
      let (lvl, name, folder) = it
      let y = i * rh
      place(top + left, dx: lvl * ind + (if lvl > 0 { 4pt } else { 0pt }), dy: y,
        box(height: rh, align(horizon, if folder { text(weight: "bold", raw(name)) } else { raw(name) })))
      if lvl > 0 {
        // parent is the nearest earlier item one level up
        let p = range(i).rev().find(j => items.at(j).at(0) == lvl - 1)
        let x = (lvl - 1) * ind + 5pt
        ln(x, p * rh + rh - 3pt, x, y + rh / 2)
        ln(x, y + rh / 2, lvl * ind + 1pt, y + rh / 2)
      }
    }
  })
}))
