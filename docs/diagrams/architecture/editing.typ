#import "common.typ": *
#show: setup

#set text(size: 11pt)

#diagram(
  spacing: (24pt, 10pt),
  card((0, 0), [CodeMirror], [Source binding]),
  card((0, 1), [ProseMirror], [Visual edit plans]),
  card((0, 2), [Neovim], [CLI bridge]),
  node((1, 1), width: 165pt, height: 120pt, corner-radius: 6pt, stroke: 0.8pt + brand, fill: tint, inset: 8pt, align(center)[
    #stack(dir: ttb, spacing: 7pt,
      [*Shared editing core*],
      [Revision checks],
      [Edit transactions],
      [Undo and redo],
      [Tracked changes],
      [Comment anchor cursors],
    )
  ]),
  card((2, 1), [Loro document], [Shared project state]),
  arrow((0, 0), (1, 1)),
  arrow((0, 1), (1, 1)),
  arrow((0, 2), (1, 1)),
  arrow((1, 1), (2, 1)),
)
