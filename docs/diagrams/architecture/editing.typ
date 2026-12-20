#import "common.typ": *
#show: setup

#set text(size: 11pt)

#diagram(
  spacing: (24pt, 10pt),
  card((0, 0), [Source], [Edit plain text]),
  card((0, 1), [Visual], [Edit formatted text]),
  card((0, 2), [Neovim], [Edit in a terminal]),
  node((1, 1), width: 165pt, height: 120pt, corner-radius: 6pt, stroke: 0.8pt + brand, fill: tint, inset: 8pt, align(center)[
    #stack(dir: ttb, spacing: 7pt,
      [*Shared editing core*],
      [Check for newer edits],
      [Apply changes together],
      [Group edits for undo],
      [Record suggestions],
      [Follow quoted text],
    )
  ]),
  card((2, 1), [Shared project], [Files and review records]),
  arrow((0, 0), (1, 1)),
  arrow((0, 1), (1, 1)),
  arrow((0, 2), (1, 1)),
  arrow((1, 1), (2, 1)),
)
