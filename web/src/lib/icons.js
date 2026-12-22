// Icon.svelte draws these in components, and iconElement draws the same
// shapes for code outside Svelte, such as the editor's widgets.
//
// The shell’s Lucide icons are
// drawn as shapes rather than fetched as a font or sprite: a few small paths
// cost less than either, and an icon in the bundle cannot arrive after its
// button. See styles/lucide-LICENSE.txt for the Lucide icons.
//
// Lucide geometry keeps its rounded corners. Redrawing a rounded rectangle
// as a square-cornered path is what made these look like icons from two sets.
export const ICONS = {
  "heading-1": [["path", "M4 12h8"], ["path", "M4 18V6"], ["path", "M12 18V6"], ["path", "m17 12 3-2v8"]],
  "heading-2": [["path", "M4 12h8"], ["path", "M4 18V6"], ["path", "M12 18V6"], ["path", "M21 18h-4c0-4 4-3 4-6 0-1.5-2-2.5-4-1"]],
  "heading-3": [["path", "M4 12h8"], ["path", "M4 18V6"], ["path", "M12 18V6"], ["path", "M17.5 10.5c1.7-1 3.5 0 3.5 1.5a2 2 0 0 1-2 2"], ["path", "M17 17.5c2 1.5 4 .3 4-1.5a2 2 0 0 0-2-2"]],
  "heading-4": [["path", "M12 18V6"], ["path", "M17 10v3a1 1 0 0 0 1 1h3"], ["path", "M21 10v8"], ["path", "M4 12h8"], ["path", "M4 18V6"]],
  "heading-5": [["path", "M4 12h8"], ["path", "M4 18V6"], ["path", "M12 18V6"], ["path", "M17 13v-3h4"], ["path", "M17 17.7c.4.2.8.3 1.3.3 1.5 0 2.7-1.1 2.7-2.5S19.8 13 18.3 13H17"]],
  "heading-6": [["path", "M4 12h8"], ["path", "M4 18V6"], ["path", "M12 18V6"], ["circle", { cx: 19, cy: 16, r: 2 }], ["path", "M20 10c-2 2-3 3.5-3 6"]],
  pilcrow: [["path", "M13 4v16"], ["path", "M17 4v16"], ["path", "M19 4H9.5a4.5 4.5 0 0 0 0 9H13"]],
  bold: [["path", "M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8"]],
  italic: [["line", { x1: 19, x2: 10, y1: 4, y2: 4 }], ["line", { x1: 14, x2: 5, y1: 20, y2: 20 }], ["line", { x1: 15, x2: 9, y1: 4, y2: 20 }]],
  underline: [["path", "M6 3v7a6 6 0 0 0 12 0V3"], ["line", { x1: 4, x2: 20, y1: 21, y2: 21 }]],
  superscript: [["path", "m4 19 8-8"], ["path", "m12 19-8-8"], ["path", "M20 12h-4c0-1.5.442-2 1.5-2.5S20 8.334 20 7.002c0-.472-.17-.93-.484-1.29a2.105 2.105 0 0 0-2.617-.436c-.42.239-.738.614-.899 1.06"]],
  subscript: [["path", "m4 5 8 8"], ["path", "m12 5-8 8"], ["path", "M20 19h-4c0-1.5.44-2 1.5-2.5S20 15.33 20 14c0-.47-.17-.93-.48-1.29a2.11 2.11 0 0 0-2.62-.44c-.42.24-.74.62-.9 1.07"]],
  "list-ordered": [["path", "M11 5h10"], ["path", "M11 12h10"], ["path", "M11 19h10"], ["path", "M4 4h1v5"], ["path", "M4 9h2"], ["path", "M6.5 20H3.4c0-1 2.6-1.925 2.6-3.5a1.5 1.5 0 0 0-2.6-1.02"]],
  sigma: [["path", "M18 7V5a1 1 0 0 0-1-1H6.5a.5.5 0 0 0-.4.8l4.5 6a2 2 0 0 1 0 2.4l-4.5 6a.5.5 0 0 0 .4.8H17a1 1 0 0 0 1-1v-2"]],
  menu: [["path", "M4 6h16"], ["path", "M4 12h16"], ["path", "M4 18h16"]],
  "more-horizontal": [["circle", { cx: 5, cy: 12, r: 1 }], ["circle", { cx: 12, cy: 12, r: 1 }], ["circle", { cx: 19, cy: 12, r: 1 }]],
  home: [
    ["path", "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"],
    ["path", "M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"],
  ],
  eye: [["path", "M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Z"], ["circle", { cx: 12, cy: 12, r: 3 }]],
  "eye-off": [
    ["path", "m3 3 18 18"],
    ["path", "M10.58 10.58a2 2 0 0 0 2.83 2.83"],
    ["path", "M9.88 5.09A10.94 10.94 0 0 1 12 4.9c7 0 10 7.1 10 7.1a13.16 13.16 0 0 1-3.06 4.04"],
    ["path", "M6.61 6.61C3.96 8.2 2 12 2 12s3 7.1 10 7.1c1.33 0 2.53-.29 3.59-.78"],
  ],
  bot: [["path", "M12 8V4H8"], ["rect", { width: 16, height: 12, x: 4, y: 8, rx: 2 }], ["path", "M2 14h2"], ["path", "M20 14h2"], ["path", "M15 13v2"], ["path", "M9 13v2"]],
  "chevrons-up": [["path", "m17 11-5-5-5 5"], ["path", "m17 18-5-5-5 5"]],
  "chevrons-down": [["path", "m7 6 5 5 5-5"], ["path", "m7 13 5 5 5-5"]],
  copy: [["rect", { width: 14, height: 14, x: 8, y: 8, rx: 2, ry: 2 }], ["path", "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"]],
  // Lucide git-fork, for making a project of your own from somebody else's.
  // A copy icon said the wrong thing: the new project is a branch off this
  // one, not a second window onto it.
  "git-fork": [
    ["circle", { cx: 12, cy: 18, r: 3 }],
    ["circle", { cx: 6, cy: 6, r: 3 }],
    ["circle", { cx: 18, cy: 6, r: 3 }],
    ["path", "M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9"],
    ["path", "M12 12v3"],
  ],
  // Lucide git-branch, for the Git panel. The GitHub mark would say the
  // panel only talks to GitHub, and it works with any Git remote.
  "git-branch": [["path", "M15 6a9 9 0 0 0-9 9V3"], ["circle", { cx: 18, cy: 6, r: 3 }], ["circle", { cx: 6, cy: 18, r: 3 }]],
  cloud: [["path", "M20 16.2A4.5 4.5 0 0 0 18 7.8 6 6 0 0 0 6.1 9.5 4 4 0 0 0 6 17.5h12a3.5 3.5 0 0 0 2-1.3Z"]],
  "git-merge": [["circle", { cx: 18, cy: 18, r: 3 }], ["circle", { cx: 6, cy: 6, r: 3 }], ["path", "M6 21V9a9 9 0 0 0 9 9"]],
  github: [
    ["path", "M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4"],
    ["path", "M9 18c-4.51 2-5-2-7-2"],
  ],
  "folder-input": [["path", "M2 9V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-1"], ["path", "M2 13h10"], ["path", "m9 16 3-3-3-3"]],

  "triangle-alert": [
    ["path", "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"],
    ["path", "M12 9v4"],
    ["path", "M12 17h.01"],
  ],
  "chevron-down": [["path", "m6 9 6 6 6-6"]],
  "chevron-up": [["path", "m18 15-6-6-6 6"]],
  "list-filter": [["path", "M3 6h18"], ["path", "M7 12h10"], ["path", "M10 18h4"]],
  // Lucide's funnel, which it called "filter" until it renamed it: which of a
  // list's entries are showing.
  filter: [["path", "M10 20a1 1 0 0 0 .553.895l2 1A1 1 0 0 0 14 21v-7a2 2 0 0 1 .517-1.341L21.74 4.67A1 1 0 0 0 21 3H3a1 1 0 0 0-.742 1.67l7.225 7.989A2 2 0 0 1 10 14z"]],
  // Lucide's arrow-up-down, for the phone's sort control.
  "arrow-up-down": [["path", "m21 16-4 4-4-4"], ["path", "M17 20V4"], ["path", "m3 8 4-4 4 4"], ["path", "M7 4v16"]],
  // Lucide's diff, for "compare since this label" in the timeline.
  diff: [["path", "M12 3v14"], ["path", "M5 10h14"], ["path", "M5 21h14"]],
  "chevron-right": [["path", "m9 6 6 6-6 6"]],
  "chevron-left": [["path", "m15 18-6-6 6-6"]],
  "arrow-left": [["path", "m12 19-7-7 7-7"], ["path", "M19 12H5"]],
  // Lucide's chevrons-left and -right, for stepping the history calendar a
  // whole year at a time beside the single chevrons that step a month.
  "chevrons-left": [["path", "m11 17-5-5 5-5"], ["path", "m18 17-5-5 5-5"]],
  "chevrons-right": [["path", "m6 17 5-5-5-5"], ["path", "m13 17 5-5-5-5"]],
  // Lucide's user and clock, for a task's assignee and its dates.
  user: [["path", "M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"], ["circle", { cx: 12, cy: 7, r: 4 }]],
  clock: [["circle", { cx: 12, cy: 12, r: 10 }], ["path", "M12 6v6l4 2"]],
  x: [["path", "M18 6 6 18"], ["path", "m6 6 12 12"]],
  // Lucide's presentation, for the PDF preview's full-screen slide mode, and
  // moon, for inverting the pages while the application is dark.
  presentation: [["path", "M2 3h20"], ["path", "M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3"], ["path", "m7 21 5-5 5 5"]],
  moon: [["path", "M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"]],
  "folder-plus": [["path", "M20 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 2h9a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2"], ["path", "M12 10v6"], ["path", "M9 13h6"]],
  book: [["path", "M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"]],
  "panel-left": [["rect", { width: 18, height: 18, x: 3, y: 3, rx: 2 }], ["path", "M9 3v18"]],
  "panel-right": [["rect", { width: 18, height: 18, x: 3, y: 3, rx: 2 }], ["path", "M15 3v18"]],
  // Lucide's book-open, for the preview's two-pages-side-by-side toggle, and contrast, for inverting the pages.
  "book-open": [["path", "M12 7v14"], ["path", "M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"]],
  contrast: [["circle", { cx: 12, cy: 12, r: 10 }], ["path", "M12 18a6 6 0 0 0 0-12v12z"]],
  "columns-2": [["rect", { width: 18, height: 18, x: 3, y: 3, rx: 2 }], ["path", "M12 3v18"]],
  // Lucide's panel-left-open, for the column at the left of the window. Not
  // panel-left, which is the "source only" arrangement's and would say the
  // wrong thing beside it.
  "panel-left-open": [
    ["rect", { width: 18, height: 18, x: 3, y: 3, rx: 2 }],
    ["path", "M9 3v18"],
    ["path", "m14 9 3 3-3 3"],
  ],
  // Lucide's folder, image and download, for the files panel: the panel
  // itself, a figure to add to it, and the directory as a zip.
  folder: [
    ["path", "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"],
  ],
  // Lucide folder-open, for the button that opens a folder.
  "folder-open": [
    ["path", "m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"],
  ],
  image: [
    ["rect", { width: 18, height: 18, x: 3, y: 3, rx: 2, ry: 2 }],
    ["circle", { cx: 9, cy: 9, r: 2 }],
    ["path", "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"],
  ],
  // Lucide image-off, for a picture the project does not have.
  "image-off": [
    ["line", { x1: 2, x2: 22, y1: 2, y2: 22 }],
    ["path", "M10.41 10.41a2 2 0 1 1-2.83-2.83"],
    ["line", { x1: 13.5, x2: 6, y1: 13.5, y2: 21 }],
    ["line", { x1: 18, x2: 21, y1: 12, y2: 15 }],
    ["path", "M3.59 3.59A1.99 1.99 0 0 0 3 5v14a2 2 0 0 0 2 2h14c.55 0 1.052-.22 1.41-.59"],
    ["path", "M21 15V5a2 2 0 0 0-2-2H9"],
  ],
  download: [
    ["path", "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"],
    ["path", "m7 10 5 5 5-5"],
    ["path", "M12 15V3"],
  ],
  "message-square": [["path", "M22 17a2 2 0 0 1-2 2H6l-4 4V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"]],
  "file-text": [
    ["path", "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"],
    ["path", "M14 2v4a2 2 0 0 0 2 2h4"],
    ["path", "M10 9H8"],
    ["path", "M16 13H8"],
    ["path", "M16 17H8"],
  ],
  // Lucide's code-xml, for editing the document source.
  "code-xml": [
    ["path", "m18 16 4-4-4-4"],
    ["path", "m6 8-4 4 4 4"],
    ["path", "m14.5 4-5 16"],
  ],
  // Lucide's bookmark, for the versions somebody marked to find again. It
  // is drawn filled where the mark is set and hollow where it is not, which
  // is the whole of the state it has to show.
  bookmark: [["path", "m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"]],
  // Lucide's pencil, for renaming a file in the directory.
  pencil: [
    ["path", "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"],
    ["path", "m15 5 4 4"],
  ],
  // Lucide's arrow-right, between the two ends of a comparison.
  "arrow-right": [
    ["path", "M5 12h14"],
    ["path", "m12 5 7 7-7 7"],
  ],
  // Lucide's file-plus, for adding one.
  "file-plus": [
    ["path", "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"],
    ["path", "M14 2v4a2 2 0 0 0 2 2h4"],
    ["path", "M9 15h6"],
    ["path", "M12 18v-6"],
  ],
  lock: [["rect", { width: 18, height: 11, x: 3, y: 11, rx: 2, ry: 2 }], ["path", "M7 11V7a5 5 0 0 1 10 0v4"]],
  "shield-check": [
    ["path", "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"],
    ["path", "m9 12 2 2 4-4"],
  ],
  unlock: [["rect", { width: 18, height: 11, x: 3, y: 11, rx: 2, ry: 2 }], ["path", "M7 11V7a5 5 0 0 1 9.9-1"]],
  // Lucide's key, for a sign-in provider with no logo of its own here.
  key: [["path", "m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"], ["path", "m21 2-9.6 9.6"], ["circle", { cx: 7.5, cy: 15.5, r: 5.5 }]],
  "log-out": [["path", "m16 17 5-5-5-5"], ["path", "M21 12H9"], ["path", "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"]],
  "log-in": [["path", "m10 17 5-5-5-5"], ["path", "M15 12H3"], ["path", "M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"]],
  help: [
    ["circle", { cx: 12, cy: 12, r: 10 }],
    ["path", "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"],
    ["path", "M12 17h.01"],
  ],
  save: [
    ["path", "M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"],
    ["path", "M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"],
    ["path", "M7 3v4a1 1 0 0 0 1 1h7"],
  ],
  link: [
    ["path", "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"],
    ["path", "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"],
  ],
  // Lucide's link-2-off, for revoking a share link: the link is broken, and
  // nothing in it is being deleted.
  "link-off": [
    ["path", "M9 17H7A5 5 0 0 1 7 7"],
    ["path", "M15 7h2a5 5 0 0 1 4 8"],
    ["line", { x1: 8, x2: 12, y1: 12, y2: 12 }],
    ["line", { x1: 2, x2: 22, y1: 2, y2: 22 }],
  ],
  check: [["path", "M20 6 9 17l-5-5"]],
  "circle-check": [["circle", { cx: 12, cy: 12, r: 10 }], ["path", "m9 12 2 2 4-4"]],
  "check-check": [["path", "M18 6 7 17l-5-5"], ["path", "m22 10-7.5 7.5L13 16"]],
  "list-checks": [["path", "m3 17 2 2 4-4"], ["path", "m3 7 2 2 4-4"], ["path", "M13 6h8"], ["path", "M13 12h8"], ["path", "M13 18h8"]],
  // Lucide's tag, for a project's tags. The dot is a circle drawn as a
  // stroke, which is the only shape this component has for a dot.
  tag: [["path", "M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"], ["circle", { cx: 7.5, cy: 7.5, r: 0.5 }]],
  // Lucide's plus, for making a new tag.
  plus: [["path", "M5 12h14"], ["path", "M12 5v14"]],
  // Lucide keyboard, for the shortcut help the bar offers.
  keyboard: [
    ["path", "M10 8h.01"], ["path", "M12 12h.01"], ["path", "M14 8h.01"], ["path", "M16 12h.01"],
    ["path", "M18 8h.01"], ["path", "M6 8h.01"], ["path", "M7 16h10"], ["path", "M8 12h.01"],
    ["rect", { width: 20, height: 16, x: 2, y: 4, rx: 2 }],
  ],
  // Lucide's refresh-cw, for minting a share link's key again. The two arrows
  // chasing each other say "same link, new key", which is what a rotation
  // is; an undo arrow would say the opposite. The Git panel's LibrePaper
  // section uses it too: a folder and its web project, each catching up with
  // the other.
  "refresh-cw": [
    ["path", "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"],
    ["path", "M21 3v5h-5"],
    ["path", "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"],
    ["path", "M8 16H3v5"],
  ],
  reply: [["path", "M7 17 2 12l5-5"], ["path", "M2 12h12a8 8 0 0 1 8 8"]],
  // Lucide's history, for the timeline.
  history: [
    ["path", "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"],
    ["path", "M3 3v5h5"],
    ["path", "M12 7v5l4 2"],
  ],
  calendar: [["path", "M8 2v4"], ["path", "M16 2v4"], ["rect", { width: 18, height: 18, x: 3, y: 4, rx: 2 }], ["path", "M3 10h18"]],
  comment: [
    ["path", "M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"],
    ["path", "M7 11h10"],
    ["path", "M7 15h6"],
    ["path", "M7 7h8"],
  ],
  highlight: [
    ["path", "m9 11-6 6v3h9l3-3"],
    ["path", "m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"],
  ],
  box: [
    ["path", "M5 3a2 2 0 0 0-2 2"], ["path", "M19 3a2 2 0 0 1 2 2"], ["path", "M5 21a2 2 0 0 1-2-2"],
    ["path", "M9 3h1"], ["path", "M9 21h2"], ["path", "M14 3h1"],
    ["path", "M3 9v1"], ["path", "M21 9v2"], ["path", "M3 14v1"],
    ["path", "m21 15-3 3-2-2-3 3v-8z"],
  ],
  star: [["path", "M11.5 2.5a.6.6 0 0 1 1 0l2.5 5.1 5.6.8a.6.6 0 0 1 .3 1l-4 4 1 5.6a.6.6 0 0 1-.9.6L12 17l-5 2.6a.6.6 0 0 1-.9-.6l1-5.6-4-4a.6.6 0 0 1 .3-1l5.6-.8z"]],
  upload: [
    ["path", "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"],
    ["path", "m17 8-5-5-5 5"],
    ["path", "M12 3v12"],
  ],
  search: [["circle", { cx: 11, cy: 11, r: 8 }], ["path", "m21 21-4.3-4.3"]],
  replace: [
    ["path", "M14 4a1 1 0 0 1 1-1"],
    ["path", "M15 10a1 1 0 0 1-1-1"],
    ["path", "M21 4a1 1 0 0 0-1-1"],
    ["path", "M21 9a1 1 0 0 1-1 1"],
    ["path", "m3 7 3 3 3-3"],
    ["path", "M6 10V5a2 2 0 0 1 2-2h2"],
    ["rect", { x: 3, y: 14, width: 7, height: 7, rx: 1 }],
  ],
  // Lucide's command icon, for the command palette.
  command: [["path", "M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3"]],
  // Lucide's list icon, from https://github.com/lucide-icons/lucide/blob/main/icons/list.svg.
  list: [
    ["path", "M3 12h.01"], ["path", "M3 18h.01"], ["path", "M3 6h.01"],
    ["path", "M8 12h13"], ["path", "M8 18h13"], ["path", "M8 6h13"],
  ],
  code: [["polyline", { points: "16 18 22 12 16 6" }], ["polyline", { points: "8 6 2 12 8 18" }]],
  quote: [
    ["path", "M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"],
    ["path", "M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"],
  ],
  table: [["path", "M12 3v18"], ["rect", { width: 18, height: 18, x: 3, y: 3, rx: 2 }], ["path", "M3 9h18"], ["path", "M3 15h18"]],
  // Lucide's sliders-horizontal, for the settings panel: preferences are
  // things set along a line, not a machine to open up.
  sliders: [
    ["path", "M21 4h-7"], ["path", "M10 4H3"],
    ["path", "M21 12h-9"], ["path", "M8 12H3"],
    ["path", "M21 20h-5"], ["path", "M12 20H3"],
    ["path", "M14 2v4"], ["path", "M8 10v4"], ["path", "M16 18v4"],
  ],
  settings: [
    ["path", "M10 2h4l.6 2.3 1.7.7 2-1.3 2.8 2.8-1.3 2 .7 1.7L23 11v4l-2.3.6-.7 1.7 1.3 2-2.8 2.8-2-1.3-1.7.7L14 23h-4l-.6-2.3-1.7-.7-2 1.3-2.8-2.8 1.3-2-.7-1.7L1 15v-4l2.3-.6.7-1.7-1.3-2 2.8-2.8 2 1.3 1.7-.7z"],
    ["circle", { cx: 12, cy: 12, r: 3 }],
  ],
  // Sharing is about people rather than about a URL, so the control that
  // opens the dialog wears people; copying the link is a `link` inside it.
  users: [
    ["path", "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"],
    ["circle", { cx: 9, cy: 7, r: 4 }],
    ["path", "M22 21v-2a4 4 0 0 0-3-3.87"],
    ["path", "M16 3.13a4 4 0 0 1 0 7.75"],
  ],
  "layout-template": [["rect", { width: 18, height: 7, x: 3, y: 3, rx: 1 }], ["rect", { width: 9, height: 7, x: 3, y: 14, rx: 1 }], ["rect", { width: 7, height: 7, x: 14, y: 14, rx: 1 }]],
  trash: [
    ["path", "M3 6h18"],
    ["path", "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"],
    ["path", "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"],
  ],
  // Lucide's undo-2, for putting a project back out of the trash. An arrow
  // that turns back on itself says "undo the deletion"; a folder or a
  // circular arrow would say "move" or "reload" instead.
  "undo-2": [
    ["path", "M9 14 4 9l5-5"],
    ["path", "M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"],
  ],
  // The PDF controls, which used to be a set of their own inside the frame.
  // They sit in the preview header now, so they are drawn from here like
  // every other control in the application rather than from four SVG files
  // masked into a shadow root. Lucide's zoom-in, zoom-out, hand and
  // text-cursor, with their `line` elements written as paths: rect, circle
  // and path are the only shapes this component draws.
  "zoom-in": [
    ["circle", { cx: 11, cy: 11, r: 8 }],
    ["path", "m21 21-4.35-4.35"],
    ["path", "M11 8v6"],
    ["path", "M8 11h6"],
  ],
  "zoom-out": [
    ["circle", { cx: 11, cy: 11, r: 8 }],
    ["path", "m21 21-4.35-4.35"],
    ["path", "M8 11h6"],
  ],
  hand: [
    ["path", "M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2"],
    ["path", "M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2"],
    ["path", "M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8"],
    ["path", "M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"],
  ],
  "text-cursor": [
    ["path", "M17 22h-1a4 4 0 0 1-4-4V6a4 4 0 0 1 4-4h1"],
    ["path", "M7 22h1a4 4 0 0 0 4-4"],
    ["path", "M7 2h1a4 4 0 0 1 4 4"],
  ],
  "text-cursor-input": [
    ["path", "M12 20h-1a2 2 0 0 1-2-2 2 2 0 0 1-2 2H6"],
    ["path", "M13 8h7a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-7"],
    ["path", "M5 16H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h1"],
    ["path", "M6 4h1a2 2 0 0 1 2 2 2 2 0 0 1 2-2h1"],
    ["path", "M9 6v12"],
  ],
  eraser: [["path", "M21 21H8a2 2 0 0 1-1.42-.587l-3.994-3.999a2 2 0 0 1 0-2.828l10-10a2 2 0 0 1 2.829 0l5.999 6a2 2 0 0 1 0 2.828L12.834 21"], ["path", "m5.082 11.09 8.828 8.828"]],
  // Lucide's send-horizontal, for sending a message from the composer.
  "send-horizontal": [["path", "M3.714 3.048a.498.498 0 0 0-.683.627l2.843 7.627a2 2 0 0 1 0 1.396l-2.842 7.627a.498.498 0 0 0 .682.627l18-8.5a.5.5 0 0 0 0-.904z"], ["path", "M6 12h16"]],
  // Lucide's square, for stopping a running reply.
  square: [["rect", { width: 18, height: 18, x: 3, y: 3, rx: 2 }]],
  // Lucide's loader-circle, spun while a local run is going.
  "loader-circle": [["path", "M21 12a9 9 0 1 1-6.219-8.56"]],
  play: [["polyline", { points: "6 3 20 12 6 21 6 3" }]],
  // Lucide's arrow-down, for jumping to the newest message.
  "arrow-down": [["path", "M12 5v14"], ["path", "m19 12-7 7-7-7"]],
  "arrow-up": [["path", "M12 19V5"], ["path", "m5 12 7-7 7 7"]],
  // Lucide's square-arrow-out-up-right, for opening the preview in a window
  // of its own: the arrow leaves the box, as the preview leaves the editor.
  "square-arrow-out-up-right": [
    ["path", "M21 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h6"],
    ["path", "m21 3-9 9"],
    ["path", "M15 3h6v6"],
  ],
  // Lucide's list-tree, for the document outline.
  "list-tree": [
    ["path", "M21 12h-8"],
    ["path", "M21 6H8"],
    ["path", "M21 18h-8"],
    ["path", "M3 6v4c0 1.1.9 2 2 2h3"],
    ["path", "M3 10v6c0 1.1.9 2 2 2h3"],
  ],
  // Lucide's file-pen-line, for a document that can be edited.
  "file-pen-line": [
    ["path", "m18 5-2.414-2.414A2 2 0 0 0 14.172 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2"],
    ["path", "M21.378 12.626a1 1 0 0 0-3.004-3.004l-4.01 4.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"],
    ["path", "M8 18h1"],
  ],
  // Lucide's house, for going back to the projects.
  house: [
    ["path", "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"],
    ["path", "M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"],
  ],
  // Lucide's circle-help, for the help menu.
  "circle-help": [
    ["circle", { cx: 12, cy: 12, r: 10 }],
    ["path", "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"],
    ["path", "M12 17h.01"],
  ],
  // Lucide's file, for a plain file with no type of its own.
  file: [
    ["path", "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"],
    ["path", "M14 2v5a1 1 0 0 0 1 1h5"],
  ],
  // Lucide's ellipsis: the same three dots as more-horizontal, for a button
  // that opens more options.
  ellipsis: [["circle", { cx: 5, cy: 12, r: 1 }], ["circle", { cx: 12, cy: 12, r: 1 }], ["circle", { cx: 19, cy: 12, r: 1 }]],
  // Lucide's redo-2, the mirror of undo-2.
  "redo-2": [
    ["path", "m15 14 5-5-5-5"],
    ["path", "M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13"],
  ],
  // Stops a running agent.
};

const SVG = "http://www.w3.org/2000/svg";

/** An <svg> element drawing the icon `name`, sized by its container's font. */
export function iconElement(name) {
  const svg = document.createElementNS(SVG, "svg");
  for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) {
    svg.setAttribute(key, value);
  }
  for (const [shape, geometry] of ICONS[name] ?? []) {
    const node = document.createElementNS(SVG, shape);
    if (typeof geometry === "string") node.setAttribute("d", geometry);
    else for (const [key, value] of Object.entries(geometry)) node.setAttribute(key, String(value));
    svg.append(node);
  }
  return svg;
}
