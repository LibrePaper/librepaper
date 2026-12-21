# ProseMirror editor

This historical demo uses the V2 editor in `web/tests/fixtures/legacy-visual/` and shared source planners in `web/src/lib/prosemirror-v2/`. The app uses `web/src/lib/compiler-visual/`. Native LaTeX, Typst, Markdown, Quarto and Org source remains authoritative. V2 projects source into ProseMirror and applies accepted edits as guarded native patches; the app host owns Loro collaboration and undo. Unsupported or ambiguous source remains available in Source mode or as protected content.

## Local demo

From the repository root:

```sh
(cd web && bun install --frozen-lockfile && bun run i18n)
cd tools/pm
bun install --frozen-lockfile
bunx vite --host 127.0.0.1
```

Open `/v2.html` on the printed URL. Typst rendering requires `web/wasm/typst.wasm`, served by the demo middleware. The default ProseMirror browser suite injects V2 for its historical scenarios.

## Focused verification

Run from the repository root. Chromium is the default browser; set `CHROMIUM` to select an executable.

```sh
node --test tools/pm/v2-*.test.mjs
LIBREPAPER_PM_V2_SOURCE_SEEDS=100 node --experimental-transform-types --test web/tests/unit/v2-source-safety.test.mjs
node tools/pm/v2-browser-suite.mjs
node web/tests/browser/prosemirror-browser.mjs
LIBREPAPER_PM_V2_FUZZ=1 LIBREPAPER_PM_V2_FUZZ_SEED=168 LIBREPAPER_PM_V2_FUZZ_ROUNDS=100 node web/tests/browser/prosemirror-browser.mjs
LIBREPAPER_PM_V2_WRITING=/absolute/manuscript-root node web/tests/browser/prosemirror-browser.mjs
node tools/pm/v2-inventory.mjs
node tools/pm/v2-fidelity.mjs --json
tools/pm/native-ime-x11.sh
LIBREPAPER_PM_ORCA_MATH=1 tools/pm/orca-x11.sh
node web/tests/e2e/visual-review-browser.mjs
```

Inventory and fidelity reports include detailed statuses; counts alone do not establish acceptance. The writing trial reads manuscript files without modifying them. Native Linux IME and Orca trials require their documented dependencies. Browser timing is diagnostic and does not establish native-device or sustained-session performance.

## Safety and remaining evaluation

The source-safety test checks guarded patches beside protected syntax in all five formats and verifies inverse patches restore exact source. Fuzz trials exercise independent Loro sessions, concurrent edits, buffering, history and protected content. Corpus probes cover only annotated spans; they do not establish fidelity for unannotated syntax or arbitrary structural edits.

Continue human evaluation of representative authored documents in each supported format. Record saved-source checks, usability issues and remaining limitations. Compare hierarchy, typography, keyboard focus, recovery access and narrow and desktop layouts against HTML preview. Compare matched workloads and report cold and warm work, paint and retained memory, including review and hidden-comment cases. Do not describe unperformed human trials as passed.
