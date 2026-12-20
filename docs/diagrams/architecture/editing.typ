#import "common.typ": *
#show: setup

#set text(size: 11pt)

#diagram(
  spacing: (24pt, 10pt),
  card((0, 0), [Source], [CodeMirror]),
  card((0, 1), [Visual], [ProseMirror]),
  card((0, 2), [Neovim], [CLI bridge]),
  node((1, 1), width: 165pt, height: 120pt, corner-radius: 6pt, stroke: 0.8pt + brand, fill: tint, inset: 8pt, align(center)[
    #stack(dir: ttb, spacing: 7pt,
      [*Shared editing core*],
      [Check file and revision],
      [Commit related edits],
      [Group edits for undo],
      [Update tracked ranges],
      [Follow comment anchors],
    )
  ]),
  card((2, 1), [Loro project], [One session per client]),
  arrow((0, 0), (1, 1)),
  arrow((0, 1), (1, 1)),
  arrow((0, 2), (1, 1)),
  arrow((1, 1), (2, 1)),
)
