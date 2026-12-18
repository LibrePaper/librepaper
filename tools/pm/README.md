# ProseMirror editors

LibrePaper has two ProseMirror implementations. V1 lives in `web/src/lib/prosemirror/`; V2 lives in `web/src/lib/prosemirror-v2/`. Common code extracted from both lives in `web/src/lib/prosemirror-shared/`. V2 is the default Visual editor engine. V1 remains available for comparison and human trial gates; `?visual=v1` selects it in the app.

Both editors display native LaTeX, Typst, Markdown, Quarto and Org source. Native source and Loro history remain authoritative. V2 parses exact source ranges and plans guarded native patches; ProseMirror is a projection and input surface, not a source serializer. Refused operations preserve native source and the existing recovery path. The app host owns undo, collaboration and source commits.

## Local demo

From the repository root, install dependencies and generate messages.

```sh
(cd web && bun install --frozen-lockfile && bun run i18n)
cd tools/pm
bun install --frozen-lockfile
bunx vite --host 127.0.0.1
```

Open `/v2.html` on the printed URL. Typst rendering requires `web/wasm/typst.wasm`, served by the demo middleware. In the app, select Visual mode for an included format; use `?visual=v1` to compare V1.

## Focused verification commands

Run from the repository root. Chromium is the default browser; set `CHROMIUM` to select another executable.

```sh
node --test tools/pm/v2-*.test.mjs
LIBREPAPER_PM_V2_SOURCE_SEEDS=100 node --experimental-transform-types --test web/tests/unit/v2-source-safety.test.mjs
node tools/pm/v2-browser-suite.mjs
LIBREPAPER_PM_V2=1 node web/tests/browser/prosemirror-browser.mjs
LIBREPAPER_PM_V2_FUZZ=1 LIBREPAPER_PM_V2_FUZZ_SEED=168 LIBREPAPER_PM_V2_FUZZ_ROUNDS=100 node web/tests/browser/prosemirror-browser.mjs
LIBREPAPER_PM_V2_WRITING=/absolute/manuscript-root node web/tests/browser/prosemirror-browser.mjs
node tools/pm/v2-size.mjs
LIBREPAPER_PM_V2_BYTES=204800 LIBREPAPER_PM_V2_BENCH=1 node web/tests/browser/prosemirror-browser.mjs
node tools/pm/v2-inventory.mjs
node tools/pm/v2-fidelity.mjs --json
node tools/pm/v2-differential.mjs /absolute/manuscript-root manifest.json --json
LIBREPAPER_PM_V2=1 tools/pm/native-ime-x11.sh
LIBREPAPER_PM_V2=1 LIBREPAPER_PM_ORCA_MATH=1 tools/pm/orca-x11.sh
LIBREPAPER_PM_V2_REVIEW=1 node web/tests/e2e/visual-review-browser.mjs
```

The browser suite covers the real app host, recovery, review, peers and supported editor workflows. The writing trial reads manuscript files without modifying them. Native Linux IME and Orca trials require their documented local dependencies. Firefox and WebKit browser runs require the matching Playwright builds. Inventory, fidelity and differential reports must be interpreted with their detailed statuses; counts alone do not establish acceptance.

## Safety evidence and limits

The source-safety unit test checks guarded patches beside protected syntax in all five formats and verifies inverse patches restore exact source. Fuzz trials exercise two independent Loro sessions, concurrent insertions/deletions, buffering, history and protected content. Corpus probes measure only independently annotated spans. They do not establish fidelity for unannotated syntax or arbitrary structural edits. Synthetic browser timing does not establish native-device or long-session performance.

The recorded handwritten V1 baseline is **25,926 lines**. Source counts are not bundle size or retirement savings. Keep the V1 fallback while acceptance gates remain open.

## Trial gates before V1 retirement

1. Resolve unsafe ownership, corruption, exposed syntax and lost edits. Demonstrate consecutive edits, paste, IME, refusals, source-dialog recovery, undo/redo and two-peer convergence on supported paths.
2. Complete sustained human writing trials on representative authored documents in each supported format, including prose, structures, Source/Visual switching and collaborative review. Record exact saved-source checks and blockers.
3. Compare hierarchy, typography, keyboard focus, recovery access and narrow/desktop layouts against HTML preview.
4. Compare matched V1/V2 workloads and report cold and warm work, paint and retained memory, including review and hidden-comment cases. Preserve the existing performance budget and disclose stalls.
5. Record acceptance of supported workflows and limitations before removing V1 paths. Check Reader linking, orphan changes, accessibility, recovery and drafts; recompute dependency closure and source accounting after each deletion. The 10,000-line reduction remains an unproven target.
