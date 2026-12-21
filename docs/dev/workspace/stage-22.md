# Workspace qualification after the architecture review

The review started at `bd078c64f`. [Editing](editing.md) describes the resulting ownership and [the overview](README.md#implementation-status-and-review-sequence) distinguishes shipped stages from open release gates.

## Visual typing

The browser benchmark used a 300-file project with 131,092 characters in the active Markdown file. Each case checked text and caret after 150 keys. The baseline at `02e34aad5` adds instrumentation to the reviewed implementation. The second run at `da4dbcbe0` includes the binding cache, shared validation and pane changes. These are local samples of synchronous input handling. They exclude waiting for a painted frame, network delivery and persistence.

| Case | Baseline p95 (ms) | Second run p95 (ms) |
| --- | ---: | ---: |
| Plain interior | 16.0 | 8.2 |
| Rich marker | 9.4 | 7.2 |
| Plain end | 9.9 | 5.3 |

Across 450 keys, directory projections fell from 1,800 to zero and active text reads from 3,600 to 2,700. The updated harness verifies the directory counter at startup. Six full reads per key remain. Profile their cost before changing the live source comparisons that reject stale writes.

The following command used the retired V2 harness. To reproduce this historical measurement, use the Stage 22 revision.

```sh
LIBREPAPER_PM_V2_BENCH=1 LIBREPAPER_PM_V2_FILES=300 \
LIBREPAPER_PM_V2_FORMAT=markdown LIBREPAPER_PM_V2_BYTES=131072 \
node web/tests/browser/prosemirror-browser.mjs
```

## Behavioral evidence

- The history browser scenario compares the live document, remounts the editor and undoes a write made before comparison. The editor scenario checks recovery of a Visual draft across mounts.
- The ProseMirror scenario replaces a text container and verifies automatic rebinding. It also follows a backward selection through Markdown and HTML renames in both directions. The document index scenario exercises rename after typing.
- The citations scenario replaces the file during a delayed Zotero request. The Insert scenario rejects an auxiliary edit inside a surrogate pair before changing the active file. The Search fixture stops Replace All on the first refusal. Preflight catches invalid inputs. A failure during execution can still leave earlier files changed.
- The storage fixture aborts compaction, aborts the retry and then recovers without typing another edit. The opening fixture retries a thrown room close. The Run scenario changes output preference while a captured request is pending.

The extended mutation campaign caught 106 of 106 curated changes. Preserving adjacent replacements separately passed the transaction unit suite. The differential trace against the pinned CodeMirror binding detected the difference in review and anchor behavior. Both suites now exercise this mutation.

```sh
node tools/test/mutations.mjs --extended
```

## Qualification scope

The web build and debug CLI with the packaged bridge at `ab7f93b4d` passed all ten workspace scenarios and all six end-to-end scenarios on a fresh local PostgreSQL database. These included the native Neovim bridge, role changes, offline reopening, Visual review, history, Git and Quarto publishing. Cross-version and rollback used an earlier development binary. A released-version rollback remains open.

The focused checks after that build exercise interrupted room cleanup, retained keyboard focus, stale citation dialog and bibliography identity, Markdown and Quarto parse-tree reuse and same-file Unicode boundaries. The rename fixture now imports a change from a peer. A local fixture commit without the directory origin could be undone together with subsequent typing.

These runs cover the changed paths. They leave the longer campaigns, independent release-runner measurements and additional history scenarios in [the test backlog](test-next.md) open. No server schema, stored document format or wire protocol changes were required.


## Outstanding release evidence

This section records the status at the Stage 22 review revision. For subsequent changes and qualification see [Stage 23](stage-23.md).

Visual runs with the hidden CodeMirror view retired. Stage 8 implementation preceded completion of its release evidence. The local runs above qualify their stated revisions and scenarios. Earlier runs supply additional behavioral and screenshot comparisons under the conditions recorded in the [extraction notes](extraction.md).

- Complete the Stage 8 reader matrix, DOM and screenshot comparisons, and shared-core three-client trace for the release candidate. Carry forward earlier evidence with its revision and scope. [Stage 8 requirements](work-order.md#stage-8-retire-the-hidden-codemirror-view) · [Comparison procedure](compatibility.md)
- Run cross-version and same-profile rollback against the actual previous released build. Preserve browser storage and the existing Neovim bridge cache and verify that pending changes reach the server once. [Cross-version and rollback requirements](compatibility.md#coverage-across-versions-and-connections)
- Complete the restored-document and recovery qualifications, isolated replay and interaction measurements, and report the remaining discussion, history, and anchor scenarios with their required or proposed status. [Release process](compatibility.md#performance-and-staged-release) · [Test follow-up](test-next.md)

All existing release requirements still apply.
