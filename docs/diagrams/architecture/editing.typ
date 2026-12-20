#import "common.typ": *
#show: setup

#diagram(
  spacing: (32pt, 12pt),
  card((0, 0), [Source], [CodeMirror]),
  card((0, 1), [Visual], [ProseMirror]),
  card((0, 2), [Neovim], [CLI bridge]),
  card((1, 1), [Shared editing core], [Revisions and undo], fill: rgb("#f3f4f3"), stroke: 0.8pt + border),
  card((2, 1), [Loro project], [One session per client]),
  arrow((0, 0), (1, 1)),
  arrow((0, 1), (1, 1)),
  arrow((0, 2), (1, 1)),
  arrow((1, 1), (2, 1)),
)
