#import "@preview/fletcher:0.5.8" as fletcher: diagram, node, edge
#let setup(body) = {
  set page(width: auto, height: auto, margin: 6pt, fill: none)
  set text(font: "Inter", size: 12pt, fill: rgb("#1a211e"))
  set raw(theme: none)
  show raw: set text(size: 10.5pt)
  body
}

#let brand = rgb("#2b5748")
#let tint = rgb("#eef3f0")
#let neutral = rgb("#f3f4f3")
#let border = rgb("#d7dad8")
#let muted = rgb("#5f6563")
#let ink = rgb("#1a211e")
#let small(body) = text(size: 10.5pt, fill: muted, body)

#let icon(name, color, size: 14pt) = box(baseline: 20%, image(bytes(read("icons/" + name + ".svg").replace("currentColor", color.to-hex())), format: "svg", width: size))

#let rh = 18pt   // tree row height
#let ind = 16pt  // tree indent per level
#let ln(x1, y1, x2, y2) = place(top + left, line(start: (x1, y1), end: (x2, y2), stroke: 0.75pt + border))

// items: (level, name, is-folder, colour)
#let tree(items) = box(height: items.len() * rh, width: 100%, {
  for (i, it) in items.enumerate() {
    let (lvl, name, folder, col) = it
    let y = i * rh
    place(top + left, dx: lvl * ind + (if lvl > 0 { 4pt } else { 0pt }), dy: y,
      box(height: rh, align(horizon, text(fill: col, if folder { text(weight: "bold", raw(name)) } else { raw(name) }))))
    if lvl > 0 {
      let p = range(i).rev().find(j => items.at(j).at(0) == lvl - 1)
      let x = (lvl - 1) * ind + 5pt
      ln(x, p * rh + rh - 3pt, x, y + rh / 2)
      ln(x, y + rh / 2, lvl * ind + 1pt, y + rh / 2)
    }
  }
})

#let t(lvl, name, folder: false, col: ink) = (lvl, name, folder, col)

#let head(ic, col, title, where) = {
  icon(ic, col)
  h(5pt)
  text(weight: "bold", title)
  linebreak()
  small(where)
}

#let card(w, h, fill, stroke, body) = block(width: w, height: h, inset: 10pt, radius: 6pt, fill: fill, stroke: stroke, align(left, body))
// A source card: header, tree, footer pinned to the bottom when the height is fixed.
#let source(w, h, fill, stroke, ic, col, title, where, items, foot) = card(w, h, fill, stroke, {
  head(ic, col, title, where)
  v(6pt)
  tree(items)
  v(1fr, weak: true)
  v(6pt)
  small(foot)
})

#let lp-tree = (
  t(0, "project/", folder: true), t(1, "paper.qmd"), t(1, "references.bib"),
  t(1, "_quarto.yml"), t(1, "figures/", folder: true), t(2, "map.png"),
)
#let run-tree = (
  t(0, "analysis/", folder: true), t(1, "data/", folder: true), t(2, "survey.csv"),
  t(1, "R/", folder: true), t(2, "helpers.R"),
)
#let env-lp = (
  t(0, "paper.qmd", col: brand), t(0, "references.bib", col: brand), t(0, "_quarto.yml", col: brand),
  t(0, "figures/", folder: true, col: brand), t(1, "map.png", col: brand),
)
#let env-run = (
  t(0, "data/", folder: true), t(1, "survey.csv"),
  t(0, "R/", folder: true), t(1, "helpers.R"),
)

#let note(ic, body) = grid(columns: (14pt + 6pt, 1fr), align: top, icon(ic, muted), small(body))

#let env-body(w) = {
  head("folder-open", muted, "Rendering environment", "Assembled on your computer")
  v(6pt)
  grid(columns: (1fr, 1fr), column-gutter: 12pt, tree(env-lp), tree(env-run))
  v(6pt)
  note("file-text")[Markdown: paths start at the document's folder]
  v(3pt)
  note("terminal")[Code: runs with the Run directory as its working directory]
}

#let env-card(w) = block(width: w, inset: 10pt, radius: 6pt, stroke: (paint: border, thickness: 0.75pt, dash: "dashed"), align(left, env-body(w)))

#let arrow(len: 30pt) = diagram(spacing: (0pt, len), edge((0, 0), (0, 1), "-|>", stroke: 0.75pt + muted))
#let outputs = small[HTML · PDF · DOCX]
