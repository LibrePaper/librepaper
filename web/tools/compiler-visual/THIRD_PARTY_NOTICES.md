# LibrePaper compiler Visual assets

This notice travels with the digest-addressed `compiler-visual-*` asset
directory emitted by `web/tools/compiler-visual/vite.mjs`. It covers the
embedded probe modules (Markdown, Typst, citations and Org). The application
serves these digest-addressed modules from its own deployment; it does not
fetch the upstream repositories at runtime.

## Source and pinned inputs

The exact source revisions and patches are selected in:

- `web/tools/compiler-visual/build.sh`
- `web/tools/compiler-visual/markdown/observer.patch`
- `web/tools/compiler-visual/typst/observer.patch`
- `web/tools/compiler-visual/typst/persistent.patch`
- `web/tools/compiler-visual/citations/observer.patch`
- `web/tools/compiler-visual/org/observer.patch`
- `web/tools/compiler-visual/wasm-probe.rs`

The pinned upstream sources and their license/notice files are available at:

- [wasm-markdown](https://github.com/LibrePaper/wasm-markdown/tree/72f75f6b2d37915403daaf3309c33b2733da1afe)
- [wasm-markdown LICENSE](https://github.com/LibrePaper/wasm-markdown/blob/72f75f6b2d37915403daaf3309c33b2733da1afe/LICENSE)
- [wasm-typst LICENSE](https://github.com/LibrePaper/wasm-typst/blob/124f6c9b2cb75913f100596d5210d5aa82c490dd/LICENSE) and [NOTICE.upstream](https://github.com/LibrePaper/wasm-typst/blob/124f6c9b2cb75913f100596d5210d5aa82c490dd/NOTICE.upstream)
- [wasm-bibliography](https://github.com/LibrePaper/wasm-bibliography/tree/cb05b250de0d4d7785e216bb701be9e2a242cfef)
- [wasm-orgmode](https://github.com/LibrePaper/wasm-orgmode/tree/58c867a0fa6e8773552770dcda6b421303a5d854)
- [wasm-orgmode LICENSE](https://github.com/LibrePaper/wasm-orgmode/blob/58c867a0fa6e8773552770dcda6b421303a5d854/LICENSE)
- [wasm-bibliography license](https://github.com/LibrePaper/wasm-bibliography/blob/cb05b250de0d4d7785e216bb701be9e2a242cfef/LICENSE)

The exact source trees, Cargo.lock files and the linked license/notice texts
must be retained with any redistribution of a rebuilt probe.

The project-level MIT texts are bundled under `LICENSES/` in this asset
directory. Typst's embedded fonts and upstream compiler notices remain covered
by its `NOTICE.upstream`; bibliography/Markdown/Org transitive dependency
notices must be regenerated from their pinned Cargo.lock files before release.

## Relinking / corresponding source

To produce corresponding sources for a shipped probe, use the same pinned
revision from `build.sh`, apply the adjacent observer/persistent patch, and
build with the locked dependencies and the `wasm32-unknown-unknown` target.
Keep the resulting source archive, Cargo lockfile and license texts alongside
the release record. A local clone may be supplied with `WASM_MARKDOWN`,
`WASM_TYPST`, `WASM_BIBLIOGRAPHY` or `WASM_ORG` to make the source used for a
relink explicit. Do not replace a pinned revision without changing the asset
manifest and this notice.

## Important dependency notice

The probe dependency graphs are Rust graphs, and their complete applicable
license set is revision-dependent. Before publishing a new binary, regenerate
the dependency notices from each pinned Cargo.lock and include the full text
of every applicable license. The emitted file records the source and
redistribution route; retain transitive dependency notices from the pinned
source archives.

## Citation Style Language data

The citations and Typst probes use [Hayagriva 0.10.1](https://crates.io/crates/hayagriva/0.10.1).
Its archive includes formatted copies of [CSL styles](https://github.com/citation-style-language/styles)
and [locales](https://github.com/citation-style-language/locales).
The [Creative Commons Attribution-ShareAlike 3.0 license](https://creativecommons.org/licenses/by-sa/3.0/)
applies to the data marked CC BY-SA below. The following credits come from
the archive metadata. LibrePaper uses the bundled data without editing it.

### Styles

- Alphanumeric (http://typst.org/csl/alphanumeric) — Martin Haug, Laurenz Mädje — MIT OR Apache-2.0
- American Anthropological Association (http://www.zotero.org/styles/american-anthropological-association) — Sebastian Karcher, Mark Dingemanse — CC BY-SA 3.0
- ACS Guide 2022 revision (http://www.zotero.org/styles/american-chemical-society) — Julian Onions, Ivan Bushmarinov, Sebastian Karcher, Patrick O'Brien — CC BY-SA 3.0
- American Geophysical Union (http://www.zotero.org/styles/american-geophysical-union) — Julian Onions, Simon Kornblith, Bruce D'Arcus, Curtis M. Humphrey, Richard Karnesky, Sebastian Karcher,  Brenton M. Wiernik — CC BY-SA 3.0
- American Institute of Aeronautics and Astronautics (http://www.zotero.org/styles/american-institute-of-aeronautics-and-astronautics) — Garrett Foster, Patrick O'Brien — CC BY-SA 3.0
- AIP Style Manual 4th edition (http://www.zotero.org/styles/american-institute-of-physics) — Richard Karnesky, Patrick O'Brien — CC BY-SA 3.0
- AMA Manual of Style 11th edition (http://www.zotero.org/styles/american-medical-association) — Julian Onions, Christian Pietsch, Daniel W. Chan, Patrick O'Brien, Andrew Dunning — CC BY-SA 3.0
- American Meteorological Society (http://www.zotero.org/styles/american-meteorological-society) — Carl J. Schreck, III, Rintze Zelle, Patrick O'Brien — CC BY-SA 3.0
- American Physical Society (http://www.zotero.org/styles/american-physics-society) — Richard Karnesky, Brenton M. Wiernik, Anna C. Véron — CC BY-SA 3.0
- American Physiological Society (http://www.zotero.org/styles/american-physiological-society) — Michael Berkowitz, Sebastian Karcher, Richard Karnesky, Patrick O'Brien — CC BY-SA 3.0
- APSA Style Manual revised 2018 edition (http://www.zotero.org/styles/american-political-science-association) — Julian Onions, Sebastian Karcher, Patrick O'Brien, Aaron Guerra — CC BY-SA 3.0
- American Society for Microbiology (http://www.zotero.org/styles/american-society-for-microbiology) — Julian Onions, Rintze Zelle, Richard Karnesky, Charles Parnot, Patrick O'Brien — CC BY-SA 3.0
- American Society of Civil Engineers (http://www.zotero.org/styles/american-society-of-civil-engineers) — Rintze Zelle, Patrick O'Brien — CC BY-SA 3.0
- American Society of Mechanical Engineers (http://www.zotero.org/styles/american-society-of-mechanical-engineers) — Richard Karnesky, Patrick O'Brien — CC BY-SA 3.0
- ASA Style Guide 6th/7th edition (http://www.zotero.org/styles/american-sociological-association) — Julian Onions, Patrick O'Brien — CC BY-SA 3.0
- Angewandte Chemie International Edition (http://www.zotero.org/styles/angewandte-chemie) — Richard Karnesky, Sebastian Karcher, Patrick O'Brien — CC BY-SA 3.0
- Annual Reviews (author-date) (http://www.zotero.org/styles/annual-reviews-author-date) — Michael Berkowitz, Julian Onions, Rintze Zelle, Sebastian Karcher, Aurimas Vinckevicius, Brenton Wiernik — CC BY-SA 3.0
- Annual Reviews (sorted by order of appearance) (http://www.zotero.org/styles/annual-reviews) — Michael Berkowitz, Julian Onions, Rintze Zelle, Sebastian Karcher, Aurimas Vinckevicius — CC BY-SA 3.0
- APA Style 7th edition (http://www.zotero.org/styles/apa) — Brenton M. Wiernik, Andrew Dunning — CC BY-SA 3.0
- Associação Brasileira de Normas Técnicas (Português - Brasil) (http://www.zotero.org/styles/associacao-brasileira-de-normas-tecnicas) — Juliana Geyna Régis, Lucas Mation, Eduardo Michelotti Bettoni, Paulo Augusto Nascimento, Iuri Gavronski, José Antonio Meira da Rocha, Mario José, Pedro P. Palazzo, Daniel Corrêa Lobato — CC BY-SA 3.0
- Association for Computing Machinery (http://www.zotero.org/styles/association-for-computing-machinery) — Patrick O'Brien, Junliang Hu — CC BY-SA 3.0
- BioMed Central (http://www.zotero.org/styles/biomed-central) — Robert M Flight, Sebastian Karcher, Patrick O'Brien, Nour Edin Darwish — CC BY-SA 3.0
- BMJ (http://www.zotero.org/styles/bmj) — Sebastian Karcher, Sean Takats, Michael Berkowitz, Patrick O'Brien — CC BY-SA 3.0
- Bristol University Press (http://www.zotero.org/styles/bristol-university-press) — Patrick O'Brien — CC BY-SA 3.0
- Cell (http://www.zotero.org/styles/cell) — Adam Mark, Julian Onions, Aurimas Vinckevicius, Patrick O'Brien — CC BY-SA 3.0
- Chicago Manual of Style 17th edition (author-date) (http://www.zotero.org/styles/chicago-author-date-17th-edition) — Andrew Dunning — CC BY-SA 3.0
- Chicago Manual of Style 18th edition (author-date) (http://www.zotero.org/styles/chicago-author-date) — Andrew Dunning — CC BY-SA 3.0
- Chicago Manual of Style 17th edition (full note) (http://www.zotero.org/styles/chicago-fullnote-bibliography) — Julian Onions, Simon Kornblith, Elena Razlogova, Frank Bennett, Andrew Dunning, Sebastian Karcher, Brenton M. Wiernik — CC BY-SA 3.0
- Chicago Manual of Style 17th edition (note) (http://www.zotero.org/styles/chicago-note-bibliography) — Julian Onions, Simon Kornblith, Elena Razlogova, Frank Bennett, Andrew Dunning, Sebastian Karcher, Brenton M. Wiernik — CC BY-SA 3.0
- Chicago Manual of Style 17th edition (notes and bibliography, subsequent author-title) (http://www.zotero.org/styles/chicago-notes-bibliography-subsequent-author-title-17th-edition) — Andrew Dunning — CC BY-SA 3.0
- Chicago Manual of Style 18th edition (notes and bibliography) (http://www.zotero.org/styles/chicago-notes-bibliography) — Andrew Dunning — CC BY-SA 3.0
- Chicago Manual of Style 18th edition (shortened notes and bibliography) (http://www.zotero.org/styles/chicago-shortened-notes-bibliography) — Andrew Dunning — CC BY-SA 3.0
- China National Standard GB/T 7714-2015 (author-date, 中文) (http://www.zotero.org/styles/china-national-standard-gb-t-7714-2015-author-date) — 牛耕田, Zeping Lee — CC BY-SA 3.0
- China National Standard GB/T 7714-2015 (note, 中文) (http://www.zotero.org/styles/china-national-standard-gb-t-7714-2015-note) — 牛耕田, Zeping Lee — CC BY-SA 3.0
- China National Standard GB/T 7714-2015 (numeric, 中文) (http://www.zotero.org/styles/china-national-standard-gb-t-7714-2015-numeric) — 牛耕田, Zeping Lee — CC BY-SA 3.0
- China National Standard GB/T 7714-2005 (numeric, 中文) (http://www.zotero.org/styles/chinese-gb7714-2005-numeric) — heromyth, Zeping Lee — CC BY-SA 3.0
- Copernicus Publications (http://www.zotero.org/styles/copernicus-publications) — Julian Onions, Didier Voisin, Patrick O'Brien, Johannes Wagner — CC BY-SA 3.0
- Council of Science Editors, Name-Year 9th edition (author-date) (http://www.zotero.org/styles/council-of-science-editors-author-date) — Patrick O'Brien — CC BY-SA 3.0
- Council of Science Editors, Citation-Sequence (numeric, brackets) (http://www.zotero.org/styles/council-of-science-editors-brackets) — Pavel Giverts — CC BY-SA 3.0
- CSE Manual: Scientific Style and Format 8th edition (citation-sequence, brackets) (http://www.zotero.org/styles/cse-citation-sequence-brackets-8th-edition) — Pavel Giverts — CC BY-SA 3.0
- CSE Manual: Scientific Style and Format 9th edition (name-year) (http://www.zotero.org/styles/cse-name-year) — Patrick O'Brien — CC BY-SA 3.0
- Current Opinion journals (http://www.zotero.org/styles/current-opinion) — David M. Kaplan — CC BY-SA 3.0
- Deutsche Gesellschaft für Psychologie 5. Auflage (Deutsch) (http://www.zotero.org/styles/deutsche-gesellschaft-fur-psychologie) — Daniel Hirsbrunner, Michael Zaugg, Patrick O'Brien, Tobias Stocker, Marius Steffen — CC BY-SA 3.0
- Deutsche Sprache (Deutsch) (http://www.zotero.org/styles/deutsche-sprache) — Philipp Zumstein — CC BY-SA 3.0
- Elsevier (author-date/Harvard, with titles) (http://www.zotero.org/styles/elsevier-harvard) — David Kaplan, Simon Kornblith, Bruce D'Arcus, Curtis M. Humphrey, Richard Karnesky, Sebastian Karcher — CC BY-SA 3.0
- Elsevier - NLM/Vancouver (citation-sequence) (http://www.zotero.org/styles/elsevier-vancouver) — Richard Karnesky — CC BY-SA 3.0
- Elsevier (numeric, with titles) (http://www.zotero.org/styles/elsevier-with-titles) — Richard Karnesky, Rintze Zelle — CC BY-SA 3.0
- Frontiers journals (http://www.zotero.org/styles/frontiers) — Sebastian Karcher, Julian Onions, Patrick O'Brien — CC BY-SA 3.0
- Future Medicine journals (http://www.zotero.org/styles/future-medicine) — Patrick O'Bien — CC BY-SA 3.0
- Future Science Group (http://www.zotero.org/styles/future-science-group) — Sebastian Karcher, Sean Takats, Michael Berkowitz, Patrick O'Brien — CC BY-SA 3.0
- Russian GOST R 7.0.5-2008 (numeric) (http://www.zotero.org/styles/gost-r-7-0-5-2008-numeric) — Yurkin Maxim, Andrew Voynov — CC BY-SA 3.0
- Cite Them Right 12th edition (author-date/Harvard) (http://www.zotero.org/styles/harvard-cite-them-right) — Patrick O'Brien — CC BY-SA 3.0
- IEEE Reference Guide version 11.29.2023 (http://www.zotero.org/styles/ieee) — Michael Berkowitz, Julian Onions, Rintze Zelle, Stephen Frank, Sebastian Karcher, Giuseppe Silano, Patrick O'Brien, Brenton M. Wiernik, Oliver Couch, Andrew Dunning — CC BY-SA 3.0
- Institute of Physics (numeric) (http://www.zotero.org/styles/institute-of-physics-numeric) — Sebastian Karcher — CC BY-SA 3.0
- ISO-690 (author-date, English) (http://www.zotero.org/styles/iso690-author-date-en) — Laure Mellifluo, Raphael Grolimund, Michel Hardegger — CC BY-SA 3.0
- ISO-690 (numeric, English) (http://www.zotero.org/styles/iso690-numeric-en) — Laure Mellifluo, Raphael Grolimund, Michel Hardegger — CC BY-SA 3.0
- Karger journals (http://www.zotero.org/styles/karger-journals) — Sebastian Karcher, Sean Takats, Michael Berkowitz, Patrick O'Brien — CC BY-SA 3.0
- Mary Ann Liebert - NLM/Vancouver (http://www.zotero.org/styles/mary-ann-liebert-vancouver) — Patrick O'Brien — CC BY-SA 3.0
- MHRA Style Guide 4th edition (notes) (http://www.zotero.org/styles/mhra-notes) — Andrew Dunning — CC BY-SA 3.0
- Modern Humanities Research Association 4th edition (notes) (http://www.zotero.org/styles/modern-humanities-research-association-notes) — Andrew Dunning — CC BY-SA 3.0
- Modern Humanities Research Association, 4th edition (note with bibliography) (http://www.zotero.org/styles/modern-humanities-research-association) — Rintze Zelle, Andrew Dunning, Sebastian Karcher, Patrick O'Brien — CC BY-SA 3.0
- Modern Language Association 8th edition (http://www.zotero.org/styles/modern-language-association-8th-edition) — Sebastian Karcher — CC BY-SA 3.0
- MLA Handbook 9th edition (in-text citations) (http://www.zotero.org/styles/modern-language-association) — Sebastian Karcher, Andrew Dunning, Patrick O'Brien — CC BY-SA 3.0
- Multidisciplinary Digital Publishing Institute (http://www.zotero.org/styles/multidisciplinary-digital-publishing-institute) — Sebastian Karcher, Patrick O'Brien, Johan van der Molen Moris, Szilárd Enyedi — CC BY-SA 3.0
- Nature (http://www.zotero.org/styles/nature) — Michael Berkowitz, Patrick O'Brien — CC BY-SA 3.0
- NLM/Vancouver: Citing Medicine 2nd edition (citation-sequence, superscript) (http://www.zotero.org/styles/nlm-citation-sequence-superscript) — Michael Berkowitz, Andrew Dunning, Petr Hlustik, Sebastian Karcher, Charles Parnot, Sean Takats — CC BY-SA 3.0
- NLM/Vancouver: Citing Medicine 2nd edition (citation-sequence) (http://www.zotero.org/styles/nlm-citation-sequence) — Michael Berkowitz, Andrew Dunning, Petr Hlustik, Sebastian Karcher, Charles Parnot, Sean Takats — CC BY-SA 3.0
- Pensoft Journals (http://www.zotero.org/styles/pensoft-journals) — Brian Stucky, Teodor Georgiev — CC BY-SA 3.0
- Public Library of Science (http://www.zotero.org/styles/plos) — Sebastian Karcher, Patrick O'Brien — CC BY-SA 3.0
- Royal Society of Chemistry (http://www.zotero.org/styles/royal-society-of-chemistry) — Julian Onions, Ivan Bushmarinov, Steven R. Kirk, Patrick O'Brien — CC BY-SA 3.0
- SAGE - NLM/Vancouver (http://www.zotero.org/styles/sage-vancouver) — Michael Berkowitz, Sean Takats, Sebastian Karcher — CC BY-SA 3.0
- SIST02 (日本語) (http://www.zotero.org/styles/sist02) — Shoji Takahashi, Eriko Amano — CC BY-SA 3.0
- SPIE journals (http://www.zotero.org/styles/spie-journals) — Yurkin Maxim — CC BY-SA 3.0
- Springer - Basic (author-date) (http://www.zotero.org/styles/springer-basic-author-date) — Jens Allmer, Sebastian Karcher — CC BY-SA 3.0
- Springer - Basic (numeric, brackets) (http://www.zotero.org/styles/springer-basic-brackets) — Charles Parnot — CC BY-SA 3.0
- Springer - Fachzeitschriften Medizin Psychologie (Deutsch) (http://www.zotero.org/styles/springer-fachzeitschriften-medizin-psychologie) — Philipp Zumstein — CC BY-SA 3.0
- Springer - Humanities (author-date) (http://www.zotero.org/styles/springer-humanities-author-date) — Sebastian Karcher, Julian Onions, Richard Karnesky, Charles Parnot — CC BY-SA 3.0
- Springer - Lecture Notes in Computer Science (http://www.zotero.org/styles/springer-lecture-notes-in-computer-science) — Ammar Memari, Mikko Ronkko — CC BY-SA 3.0
- Springer - MathPhys (numeric, brackets) (http://www.zotero.org/styles/springer-mathphys-brackets) — Charles Parnot — CC BY-SA 3.0
- Springer - SocPsych (author-date) (http://www.zotero.org/styles/springer-socpsych-author-date) — Charles Parnot — CC BY-SA 3.0
- Springer - NLM/Vancouver (citation-sequence, brackets) (http://www.zotero.org/styles/springer-vancouver-brackets) — Charles Parnot, Patrick O'Brien — CC BY-SA 3.0
- Taylor & Francis Journals Standard Reference Style Guide: Chicago author-date version 2.0 (http://www.zotero.org/styles/taylor-and-francis-chicago-author-date) — Andrew Dunning — CC BY-SA 3.0
- Taylor & Francis - NLM/Vancouver (citation-sequence, brackets) (http://www.zotero.org/styles/taylor-and-francis-national-library-of-medicine) — Sebastian Karcher, Patrick O'Brien — CC BY-SA 3.0
- The Institution of Engineering and Technology (http://www.zotero.org/styles/the-institution-of-engineering-and-technology) — Sebastian Karcher — CC BY-SA 3.0
- The Lancet (http://www.zotero.org/styles/the-lancet) — Sebastian Karcher — CC BY-SA 3.0
- Thieme-German (Deutsch) (http://www.zotero.org/styles/thieme-german) — Sebastian Karcher, Michael Berkowitz, Sean Takats, Christoph Mann, Patrick O'Brien — CC BY-SA 3.0
- Trends journals (http://www.zotero.org/styles/trends-journals) — Adam Zeilinger, Julian Onions, Rintze Zelle, Stephen Frank, Michael Berkowitz, Thomas Kluyver, Patrick O'Brien — CC BY-SA 3.0
- Turabian 9th edition (author-date) (http://www.zotero.org/styles/turabian-author-date) — Tony Chuang, J. David Stark — CC BY-SA 3.0
- Turabian 8th edition (full note) (http://www.zotero.org/styles/turabian-fullnote-bibliography-8th-edition) — Elena Razlogova, Sebastian Karcher, Brenton M. Wiernik — CC BY-SA 3.0
- Vancouver (superscript) (http://www.zotero.org/styles/vancouver-superscript) — Michael Berkowitz, Sean Takats, Sebastian Karcher — CC BY-SA 3.0
- Vancouver (http://www.zotero.org/styles/vancouver) — Michael Berkowitz, Sean Takats, Sebastian Karcher — CC BY-SA 3.0

### Locales

- af-ZA — CC BY-SA 3.0
- ar — Mazen Amria, abdealikhurrum, Dr. Ayman Saleh — CC BY-SA 3.0
- bal-PK — عثمان — CC BY-SA 3.0
- bg-BG — Valeriya Simeonova — CC BY-SA 3.0
- brh-PK — عثمان — CC BY-SA 3.0
- ca-AD — anidal, javimat, jotaemi — CC BY-SA 3.0
- cs-CZ — nosaal, Andrew Dunning, libora, Michal Hoftich — CC BY-SA 3.0
- cy-GB — CC BY-SA 3.0
- da-DK — Niels Erik Wille, Jonas Nyrup, hafnius, mufalab — CC BY-SA 3.0
- de-AT — Till A. Heilmann, Georg Duffner, Sebastian Karcher, Sylvester Keil, jakov, Frank Bennett, Patrick O'Brien, Nicolas Chachereau — CC BY-SA 3.0
- de-CH — Till A. Heilmann, Sylvester Keil, jakov, Sebastian Karcher, Patrick O'Brien, Nicolas Chachereau — CC BY-SA 3.0
- de-DE — Till A. Heilmann, Ulrich, Rintze M. Zelle, Sebastian Karcher, jakov, Patrick O'Brien, Nicolas Chachereau — CC BY-SA 3.0
- el-GR — thanasis57, dimtamb, Patrick O'Brien — CC BY-SA 3.0
- en-GB — Andrew Dunning, Sebastian Karcher, Rintze M. Zelle — CC BY-SA 3.0
- en-US — Andrew Dunning, Sebastian Karcher, Rintze M. Zelle, Denis Meier, Brenton M. Wiernik — CC BY-SA 3.0
- es-CL — Scott Sadowsky — CC BY-SA 3.0
- es-ES — javimat — CC BY-SA 3.0
- es-MX — Juan Ignacio Flores Salgado — CC BY-SA 3.0
- et-EE — Andrew Dunning — CC BY-SA 3.0
- eu — Amaraun, Miren BZ — CC BY-SA 3.0
- fa-IR — Hamed Heydari, abdealikhurrum — CC BY-SA 3.0
- fi-FI — Janne Huovari, snissine, villelahtinen, Juhana Venäläinen, Tuomas Hietala, Luukas Pörtfors — CC BY-SA 3.0
- fr-CA — Grégoire Colly, Collectif Zotero francophone — CC BY-SA 3.0
- fr-FR — Grégoire Colly, Collectif Zotero francophone — CC BY-SA 3.0
- gl-ES — Manuel Magán, David Cotelo Varela, Andrea Real — CC BY-SA 3.0
- he-IL — roypeled1, dinkame — CC BY-SA 3.0
- hi-IN — Neha Srivastava — CC BY-SA 3.0
- hr-HR — tvrbanec — CC BY-SA 3.0
- hu-HU — Miklos Vajna, Simon Farády — CC BY-SA 3.0
- hy-AM — Hayk M. Kocharyan, Marat M. Yavrumyan, Armenian Language Technology Research Laboratory — CC BY-SA 3.0
- id-ID — faizhabibullah, Deden Habibi, xbypass, mzaini30, rusli3 — CC BY-SA 3.0
- is-IS — dadamaster, styrmirm, magnimarels — CC BY-SA 3.0
- it-IT — Filippo Vomiero — CC BY-SA 3.0
- ja-JP — Shoji Takahashi, cmplstofB — CC BY-SA 3.0
- km-KH — CC BY-SA 3.0
- ko-KR — CC BY-SA 3.0
- la — Andrew Dunning — CC BY-SA 3.0
- lij-IT — Jean Maillard — CC BY-SA 3.0
- lt-LT — Valdemaras Klumbys — CC BY-SA 3.0
- lv-LV — Andris Lupgins, Kristiāns Francis Cagulis, Andrew Dunning — CC BY-SA 3.0
- mn-MN — CC BY-SA 3.0
- ms-MY — Fareed Sairi, Farah Diba Abu Bakar — CC BY-SA 3.0
- nb-NO — Guttorm Flatabø, Stian Øby Johansen — CC BY-SA 3.0
- nl-NL — Rintze M. Zelle, K. Avonts — CC BY-SA 3.0
- nn-NO — Guttorm Flatabø, Stian Øby Johansen — CC BY-SA 3.0
- pa-PK — عثمان — CC BY-SA 3.0
- pl-PL — pAo, Michal, Pendzoncymisio, Natalia L, Kacper Kłosowski — CC BY-SA 3.0
- pt-BR — José Antonio Meira da Rocha, Meira da Rocha, Renato Cirino, André Luiz Appel, Isabelly Silva — CC BY-SA 3.0
- pt-PT — Jonadabe PT, André Luiz Appel — CC BY-SA 3.0
- ro-RO — Nicolae Turcan, Alin Andrei Bălașa, Dorin Jorea — CC BY-SA 3.0
- ru-RU — Alexei Kouprianov — CC BY-SA 3.0
- sk-SK — Tomáš Ferianc, kohafan, Peter Kubala — CC BY-SA 3.0
- sl-SI — Kristof Ostir, ratek1, Uroš Mikanovič — CC BY-SA 3.0
- sr-Cyrl-RS — CC BY-SA 3.0
- sr-Latn-RS — Nikola N. Grubor — CC BY-SA 3.0
- sr-RS — CC BY-SA 3.0
- sv-SE — torfeur, Sylvester Keil, Sebastian Karcher, Ulf Harnhammar — CC BY-SA 3.0
- th-TH — Dusit Laohasinnarong, Watcharakorn Kaobath — CC BY-SA 3.0
- tl-PH — leen p — CC BY-SA 3.0
- tr-TR — ekizyener, Binici, cengiza, Muhammet Tarakçı, A. Harun Korkmaz — CC BY-SA 3.0
- uk-UA — Bohdana Ivahnenko — CC BY-SA 3.0
- vi-VN — dowens76, Hung Quoc Vo, Tran Quang Cuong — CC BY-SA 3.0
- zh-CN — rongls, sati-bodhi, Heromyth, Zeping Lee, 韩小土, 韩敏义 — CC BY-SA 3.0
- zh-TW — sati-bodhi — CC BY-SA 3.0
