# Workspace Stage 2 reader baseline

The baseline is `dev` at `8b6897832`. Integrated corrections are `9bd5338e9`,
and the initial Reader source matches `9756fd699`. The three-client trace is
`f12234642` and the cross-version checks are `324d10615`.
Offline editing and access checks were corrected in `8840dca68`.

## Environment

- Chromium `157.0.8103.78`, Neovim `0.12.4`, PostgreSQL `17.12`.
- Installed LibrePaper `v0.0.105`, SHA256
  `b8cc60e3677eb5fbdb8d85f18f892a096e0cf150245d1b404d9ae58f1bf7c510`.
- `assets.lock` SHA256
  `2ddabee5185c5755fbc6be49a9485d425d03e97dd35effae6c2de84e415312df`
- `web/loro-codemirror.lock` SHA256
  `6bb31fc8dff0b326b5dc0fbf8d224861afeebe0709eda1e78efb97b6603fe755`.

Use a disposable PostgreSQL 17 database, generated Paraglide messages and web
vendor dependencies. From the repository root, export the deployment settings
for all scenarios. Set paths and URL to the local environment. `MIRROR` points
to the wasm-latex mirror directory.

```sh
export LIBREPAPER_PREVIOUS_BINARY=/path/to/previous/server
export LIBREPAPER_TEST_BINARY=/path/to/candidate/server
export LIBREPAPER_TEST_POSTGRES_URL=postgres://... # disposable PostgreSQL 17 database
export LIBREPAPER_TEST_BRIDGE_CLI=/path/to/librepaper
export LIBREPAPER_BUILD_BRIDGE=1
export MIRROR=/path/to/wasm-latex/mirror
export LIBREPAPER_LAYOUT_OUTPUT=/tmp/workspace-layout
```

Save the normal binary separately before building the trial.
For the regular build run `bun run build` from `web/`, then
`LIBREPAPER_BUILD_BRIDGE=1 cargo build -p librepaper` from the root.
Use the resulting `target/debug/librepaper` for both the server and bridge.
Run the following commands from `web/`.

```sh
node tests/e2e/workspace-layout.mjs
node tests/e2e/workspace-popout.mjs
node tests/e2e/workspace-rollback.mjs
node tests/e2e/browser-smoke.mjs
node tests/e2e/history-browser.mjs
node tests/e2e/track-changes-browser.mjs
node tests/e2e/visual-review-browser.mjs
node tests/e2e/workspace-cross-version.mjs
node tests/e2e/workspace-offline.mjs
node tests/e2e/workspace-offline-role.mjs # metadata override scenario
node tests/e2e/workspace-offline-revocation.mjs # real revoked editor link
node --test editors/bridge.integration.test.mjs
```

Start the optional Markdown and Typst trial build at the repository root.

```sh
cd web
VITE_VISUAL_TRIAL_FORMATS=markdown,typst bun run build
cd ..
LIBREPAPER_BUILD_BRIDGE=1 cargo build -p librepaper
export LIBREPAPER_TEST_BINARY="$PWD/target/debug/librepaper"
cd web
node tests/e2e/visual-trial-browser.mjs
```

## Corrections and observations

- Offline recovery preserves pending edits until replay succeeds, including
  unresolved dependency bytes when a server response is incomplete.
- Browser PDF export preserves the exact requested tree when queued, while
  normal preview requests coalesce and TeXyoN keeps its separate queue path.
- Insert uses the active Visual selection and rejects a stale target after an
  editor-surface switch.
- A local write in the debounce window counts as pending. The Reader waits
  for local persistence before claiming that offline work is kept locally.
- The offline regression opens a real Markdown document, interrupts the room
  while HTTP still works, edits, reloads, edits again, then reloads with all
  network access disabled. Both edits were still local before reconnect.
  The browser and server then converged on the exact expected text.
- A simulated metadata downgrade to commenter disabled editing and kept the
  pending text local until editor access returned. In a separate test the
  owner revoked an actual editor link. The peer lost the editor and the
  server retained the original text.
- The original control and initial candidate timed out at `writing-peer.mjs:40`.
  Review decoration updates republished the focused cursor, triggering another
  review update. Fix `9756fd699` stops selection notifications for review-only
  transactions. The trial, focused ProseMirror and shared cursor checks passed.

## Observed behavior

The candidate passed 52 smoke checks. The Visual review suite passed for
LaTeX, Typst, Markdown and Quarto. A peer caret can split the visible text
of one annotation across spans. The trace compares the joined passage for
each original annotation ID on both clients. Keyboard focus, preview locking,
detached preview updates and split layout restoration passed.

Both the previous and candidate bundles stayed loaded across the reconnect
test. The two profiles edited different paragraphs concurrently, saved both
edits, lost the room connection and recovered the exact combined source.

Desktop, open File menu and phone PNGs
matched the installed release byte for byte after the Markdown preview rendered.
The same-profile rollback retained source, file IDs and a seeded unsent comment.
The comment check exercises stored data across versions. It does not simulate
a lost acknowledgment.

The Source and Visual browser profiles and headless Neovim edited one room
using the bundled bridge. Neovim undo and redo retained both browser edits.
The Visual editor withdrew its cursor before the Neovim disconnect assertion.

## Limits

The installed release and the initial baseline both unmounted Source after a
sustained room disconnect. The corrected Reader keeps it mounted. The
cross-version trace exercises edits before disconnection and convergence
after reconnect. Offline reload requires the Reader shell, project metadata
and usable text to have been cached successfully in that profile. See the
[Stage 0 evidence](baseline.md) for the separate recovery probes.

Tracked changes, comment anchors and IME still need three-client coverage.
Recovery evidence uses deliberately incomplete or seeded legacy records.
The queued export probe does not establish how often it occurs through menus.
