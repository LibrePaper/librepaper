# Stage 23 architecture follow-up

Stage 23 follows the [Stage 22 review at `0db34e697`](stage-22.md). It addresses the binding, editing lifetime, and offline recovery findings. [Editing](editing.md), [sessions](session.md), and [Reader ownership](reader-ownership.md) describe the current contracts.

## Implementation

- Editor supplies one live file binding and native surface tokens to the controller. The browser collaboration session retains history, revisions, and Visual draft recovery through editor teardown. Browser history owns Vim and Visual grouping policy, and the bridge resolves snapshots without mutating its RPC revision state.
- Planned writes reuse verified bindings and session path lookup. Source preflights Insert before writing and groups related file edits in one undo action. Bibliography planning has its own module. Ambiguous repeated-text rebases are refused. Grouping preserves a common undo boundary across files, with separate commits still possible.
- Explicit Run owns request capture and terminal outcome decisions. History and Git share a read-only comparison editor. Preview, Run, and export retain their own input and publication rules.
- Controlled close can recognize confirmed durable coverage after a failed local cache write. Cache inspection and replay handle editor and suggestion scopes independently and preserve unread or quarantined records.

## Offline recovery and rollback

An unscoped cache may contain ordinary editor writes. Replaying those writes when the user returns as a suggester can submit work authored under a different authority. The browser therefore hydrates only the suggestion-scoped UUID cache for a suggester. The editor retains the existing unscoped key, can migrate older snapshot and update records, and can replay suggestion work on promotion. No server schema, wire format, or Loro record change is needed.

An authorized suggester can download recoverable text from a readable pre-scoping UUID cache as a local-source ZIP. The archive reads an isolated copy and leaves the cache intact. The recovery path depends on readable source from that UUID record. Corrupt bytes and older alias-only records fall outside its coverage.

Use the published **v0.0.105** binary as the previous build for compatibility and same-profile rollback. Keep IndexedDB, the cached shell, and the Neovim bridge cache. The previous build can use its existing editor cache and open server-durable source. Pending suggestions held only in the new scoped cache require a compatible client for replay. Record that limitation separately from any successful ordinary-editor rollback, preserve the scoped cache, and verify exact-once delivery and durability on recovery.

## Verification

The same-profile downgrade reproduced an ordinary editor edit reaching the server under a suggestion-only session before the fix. The corrected client keeps both ordinary and tracked editor edits out of that session. Local role metadata is best effort. A client that cannot write metadata checks current authority again at reconnect. An older executable lacks this protection, so restore editor access or reconcile pending editor work before rolling back an affected installation.

- At `ecfe2b685`, the web build and debug CLI with embedded bridge passed all ten workspace scenarios and six standard deployment scenarios on disposable PostgreSQL. The comparison binary was the published v0.0.105 Linux x86-64 musl release (archive SHA-256 `657334bb46b68818cf56ba5fde33077876ce169dff6a2370638b29a18c27c3a6`). The earlier browser and bridge reopened the existing profile and bridge cache and read the exact source. The suite also covered cross-version editing, offline crash and restart, revocation, and Visual review in four formats.
- The dual-cache case promotes the account before starting the old executable. It requires both cache keys to survive rollback. Reopening the candidate must deliver the exact complete text and a clean browser must see precisely the three tracked insertions. This checks recovery across versions without assuming that v0.0.105 understands the newer key.
- The extended campaign at `b56a316f9` killed 108 of 108 selected mutations. The implementation run also passed 2,836 ProseMirror and 16 tooling tests. These counts describe the selected suites.
- The 300-file Markdown typing probe at `8a8354454` recorded four active full-text reads per key, down from six at Stage 22. At `e74c3db4f`, after reusing verified plan bases, 150 inputs in each of three 128 KiB cases took two reads per key and zero directory projections. Input handler p95 was 7.7 ms for plain interior, 7.4 ms for a rich marker and 7.1 ms at the end. This is a local workload measurement.
- At `cf9d043c8`, the final corrections passed 300 affected web tests, Svelte checks with zero warnings, Insert with standard and Vim keys, citations and editor browser tests. Both builds and the full offline-role deployment scenario passed again, including released-binary rollback and a clean-profile check of all tracked insertions. The wider deployment results above apply to the earlier revision.

## Outstanding release evidence

Apply the existing [compatibility requirements](compatibility.md) and [Stage 8 gate](work-order.md#stage-8-retire-the-hidden-codemirror-view). A released-binary rollback result must identify the scopes exercised, durable source observed, and pending material preserved or delivered. Report the reader matrix, DOM comparisons, three-client trace, and recovery qualification against their actual revisions and fixtures. Other test follow-up remains tracked in the [qualification backlog](test-next.md).
