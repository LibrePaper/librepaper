# Stage 10 test operator notes

The [behavior matrix](test-matrix.md) maps assertions to client surfaces. The [test tiers](test-tiers.md) describe deployment prerequisites and report handling. Run these commands from the repository root after preparing the web dependencies and generated messages. The workspace suite needs an embedded-bridge debug build, disposable PostgreSQL, Chromium, Neovim and Bun. Use a disposable database for the compaction gate because deployment fixtures clear tables.

```sh
tools/test/suite workspace
LIBREPAPER_TEST_POSTGRES_URL="$DISPOSABLE_DB_URL" cargo test -p librepaper --test deployment_gates aborted_compaction_commit_preserves_writes_across_engine_restart -- --ignored --test-threads=1
cargo test -p librepaper-document --test loro seeded_rust_and_javascript_loro_histories_round_trip -- --ignored
```

## Coverage and CI

```sh
tools/test/coverage-wide.sh /tmp/librepaper-coverage
tools/test/coverage-wide.sh /tmp/librepaper-coverage /path/to/base/coverage.json
node tools/test/mutations.mjs --extended --report /tmp/librepaper-mutations.json
```

The broad report records per-file line coverage for default-feature Rust workspace lib/bin unit harnesses and tracked JavaScript and TypeScript exercised by the Node unit suite. Its scope excludes browser and deployment behavior, Svelte, Rust integration tests and doctests. Rust line counts can include inline tests. The comparison uses an exact base revision report when available and otherwise the workflow publishes absolute coverage. Use line coverage and selected mutation outcomes alongside the behavior matrix. The [qualification workflow](../../../.github/workflows/workspace-qualification.yml) publishes coverage artifacts and runs 1,000 collaboration scenarios and extended mutations on its schedule or by manual dispatch. Normal CI runs the short fixed-seed collaboration campaign.

## Seeds and guided fuzzing

```sh
(cd web && CAMPAIGN_SEED=42 node --experimental-transform-types --import ./tests/helpers/ts-resolve.mjs --test tests/unit/collaboration-campaign.mjs)
FUZZ_TARGETS=history FUZZ_SECONDS=60 tools/test/suite fuzz
cargo +nightly fuzz run --fuzz-dir tools/test/fuzz -s none history /path/to/failing-input
```

Set `CAMPAIGN_COUNT` to extend a local run. With no settings the campaign runs eight scenarios. A failure prints the seed and an exact `CAMPAIGN_SCHEDULE` replay of the reduced operation list. The scheduled campaign derives its seed from the run ID, so retries retain the seed. The Rust and JavaScript differential fixture uses fixed seeds 1, 42, `0x5eed` and `0xdecafbad`.

The history fuzz target uses checked-in corpus inputs for two files, Unicode and adjacent edits, and rename/remove/recreate histories. Install `cargo-fuzz` and select the nightly toolchain for guided runs. Replay saved failures from `tools/test/fuzz/artifacts/history/` with the same target. The [fuzz workflow](../../../.github/workflows/fuzz.yml) runs a bounded pass on its schedule or by manual dispatch and uploads failing inputs.

Two known anchor failures have reduced TODO assertions in the [anchor fixture](../../../web/tests/unit/anchors-loro.mjs). Seed 3247 selects the inserted `g` at the old location instead of the moved `IJK`. The winning placement points into deleted text. Seed 3437 leaves the cached start one position behind the cursor after a concurrent insert at a deleted start. The reduced cases still assert surrounding text and placement behavior.

## Synthetic replay probe

```sh
cargo test --release -p librepaper-engine --lib typing_history_reconstruction_probe -- --ignored --nocapture
```

One local release-profile run used a 1 MiB seed and three independent typists. At 3,000 updates, individual update import took 1.32 s and batch import took 9.12 ms. At 14,820 updates, individual update import took 42.04 s and batch import took 35.93 ms. The largest replay was 2,603,961 bytes and the snapshot was 138,654 bytes. Snapshot export took 6.72 ms, the coverage proof took 0.86 ms, snapshot import took 0.16 ms and snapshot projection took 1.41 ms. The diagnostic excludes network, typing intervals, PostgreSQL and object storage. These are synthetic timings for the reconstruction paths.

The probe matches the benchmark’s three independent typing histories, including reuse of the seed author by the first typist. Five release runs of `batched_import_cost_probe` took 1.84–2.51 ms to import a 1 MiB opening and a single later update together, versus 0.93–1.25 ms serially. Peak process RSS across those short probes was 21.1 MiB. The historical multi-second batch cost documented in the sequencer did not recur. The next experiment should measure peak memory and repeat the sustained workload with a candidate replay strategy. The release deadline and production implementation are unchanged.

## Local qualification evidence

At `56e4d4930`, the broad run measured 64,716 of 121,862 Rust lines (53.11%) and 62,579 of 73,928 web lines (84.65%). It listed 15 Rust and 111 web files without line data separately. The figures include inline Rust tests and exclude unmapped TypeScript lines. For example, the inline scanner rose from 82 to 390 of 465 lines after the new source-preservation cases.

A separate local run used isolated PostgreSQL clusters and the same instrumented engine, room and server harnesses with the ignored-test filters from `tools/dev/db`. All 120 engine, 60 room and 244 server cases passed. Combining line hits with the unit run added 38,518 covered lines, bringing Rust to 103,234 of 121,862 (84.71%). In the room comments module alone, the count rose from 87 to 1,002 of 1,225. The automatic PR report includes only the unit run.

The first extended mutation pass caught 95 of 100 changes. New checks cover stale expected text, moved targets, document identity and recovery from a nonempty server head. The pinned diff library already prevents the fifth mutation’s surrogate split for well-formed inputs. A byte-range mutation for an astral replacement took its place. The revised suite caught all 100 selected changes. This score applies to the curated set.

The final 1,000-history campaign used seed 4147483647 and included edits inside anchored passages. A separate fault experiment forced pending durability to zero. The reducer isolated a single anchor creation and the printed schedule reproduced the failed assertion. The deployment run passed all ten workspace cases with a pre-refactor binary for rollback. These are local results. Hosted qualification still needs a workflow run.
