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
