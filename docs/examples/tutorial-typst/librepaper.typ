= Learn LibrePaper with Typst

#figure(image("librepaper-icon.png", width: 24%), caption: [The LibrePaper icon, loaded as a relative project asset.])

Welcome to LibrePaper. Edit this sentence in the browser and watch the preview update. Your Typst source, comments, highlights, and labels travel with the document.

== Source and preview

This file is Typst. LibrePaper's pinned compiler runs in a browser WebAssembly worker. The server synchronizes the source and does not compile documents or store rendered PDFs. The command-line project export copies source and assets; it does not render documents or export comments.

== A small scientific example

For a sample of size $n$, the standard error of a mean is

$ "SE" = s / sqrt(n) $

A formula is a rule a machine can be made to follow, the point Ada Lovelace made when she described the Analytical Engine weaving algebraic patterns @lovelace1843. Type `@` in the editor to cite another entry from `references.bib`.

#include "sections/rendering.typ"

The icon above is a relative project asset. Change its width, then make a label so a collaborator can compare the edit with the previous version.

== What Typst adds

Typst combines markup, math, and scripting in one compact source file. A small function can keep repeated labels consistent:

#let estimate(value, unit: "") = [estimate: #value#unit]

#estimate(0.42)

Try changing the estimate and leave a comment on this paragraph. Typst Universe packages can be imported with `#import`; LibrePaper fetches requested packages through the host and recompiles with the immutable package version.

Checklist for a first session:

- [x] Open this file in the browser
- [ ] Change the caption of the icon
- [ ] Change the value passed to the estimate function
- [ ] Leave a comment on the paragraph above the checklist

== Working with other clients

A document previews as HTML by default; choose Typst PDF preview for printed layout, or stay on the experimental Typst HTML preview for flowing, semantic output. If a document contains executable Calepin chunks, the desktop app runs them when you press Run code, and the preview shows the stored results. A project export creates an independent local copy of source and assets. Readers render the shared source in their browser and do not need Typst installed.

#bibliography("references.bib", style: "american-psychological-association")
