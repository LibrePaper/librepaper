# Historical backup qualification

Use a trusted backup on an isolated machine as an unprivileged user. Install PostgreSQL CLI tools, Node and jq. Choose a private temporary filesystem with space for the bundle, restored objects and database. Never point tests at a live database.

Build the verifier from the repository root and supply a matching LibrePaper binary.

```sh
cargo test --release --locked -p librepaper --test backup_drill_verify --no-run --message-format=json |
  jq -r 'select(.target.name=="backup_drill_verify" and .executable!=null)|.executable'
export LIBREPAPER_HISTORY_VERIFIER=/absolute/path/to/emitted/test/executable
```

## Local fixture

Stage a sanitized CLI backup directory containing the manifest, database dump and objects. The operator is responsible for sanitization. This mode does not contact restic.

```sh
node tools/test/backup/historical.mjs --sanitized-bundle /path/to/bundle /path/to/librepaper
```

## Authorized repository drill

Install restic and configure the repository and read-only credentials in the operator environment. The harness has no default repository and does not use SSH. Access to production backups requires explicit authorization.

```sh
node tools/test/backup/historical.mjs --latest-restic /path/to/librepaper
```

The harness selects and pins the newest snapshot containing `/librepaper-backup.tar`. It streams the archive with `--no-lock --no-cache` and extracts only `var/backups/librepaper/current` into a private temporary directory. Signing keys and deployment configuration are excluded.

## Interpreting a result

The harness rejects manifests with missing objects and uses the restore CLI with a new socket-only PostgreSQL cluster. It starts no application service. The verifier reads the restored data with a restricted local environment. It projects active document heads and stored history points. The default check does not exercise login or editing.

Success requires a zero verifier exit, exactly one valid aggregate, at least one head and no errors. The aggregate reports successful heads and history points, then counts admission, head projection, frontier decoding, historical projection and query failures. Diagnostics expose only fixed categories and process results. A projection failure warrants investigation before drawing conclusions about recoverability.

Temporary copies are removed on normal completion and handled errors. A failed PostgreSQL shutdown retains the cluster directory. After an interruption, check for surviving private clusters and temporary data before leaving the machine.

## Compare a release with a candidate

Build the same test against both engines in separate worktrees. Copy `crates/librepaper/tests/backup_drill_verify.rs` and its sibling `migration/` directory into the release worktree, leaving engine code and dependency pins untouched. Use the build command above in each worktree and keep each binary in a separate location. Record both Git revisions. The harness rejects byte-identical binaries, but distinct binaries alone cannot establish their provenance.

### Synthetic rehearsal

Build `librepaper` as well as the verifier in each worktree. The rehearsal rejects identical application binaries and identical verifier binaries. With those four executables already built, run the full local rehearsal from the current worktree.

```sh
bash tools/test/backup/migration-rehearsal.sh \
  /path/to/previous/librepaper /path/to/previous/verifier \
  /path/to/current/librepaper /path/to/current/verifier
```

Run as an unprivileged user with PostgreSQL CLI tools and Node on `PATH`. The script uses the previous application to publish the checked-in synthetic Markdown projects, compacts them and publishes two edits per project. It backs up that source with the previous CLI, restores it with the current CLI and runs both verifiers against the same restored copy. The candidate's strict replay must report exactly two heads and four labels. The comparison always requires matching fingerprints for the restored copy and uses seed `314159`. Each regenerated source has fresh operation and file IDs, so the generated fixture has no pinned fingerprint. A known fingerprint supplied as `LIBREPAPER_EXPECTED_MIGRATION_FINGERPRINT` must match exactly.

The rehearsal uses temporary local PostgreSQL clusters and a loopback source server. It requires no deployment credentials, database URL, or backup repository. The fixture's local sign-in key and database are generated for the run and removed with the temporary files.

### Existing bundle

```sh
export LIBREPAPER_MIGRATION_BASELINE=/path/to/release/verifier
export LIBREPAPER_HISTORY_VERIFIER=/path/to/candidate/verifier
export LIBREPAPER_MIGRATION_SEED=314159
node tools/test/backup/historical.mjs --sanitized-bundle /path/to/bundle /path/to/candidate/librepaper
```

The same optional variables work for an authorized repository drill. Both engines read the same restored database. The seed and document order determine file selection and edits. Each text-bearing document supplies one file to three independent forks. Each fork makes twelve edits, checks local text against a character array, and receives repeated updates out of order. The verifier checks convergence, unique markers, version vectors and snapshot reload. Documents without text contribute to the head checks only.

The comparison covers projected heads, head vectors, historical content and the final edited text. The harness keeps the comparison digest private. If normal history checkout fails, the verifier tries forward reconstruction from the recorded operations and requires the stored tree digest to match. The separate strict candidate replay still fails on any normal checkout error. Recovery never writes a repair. This exercise runs inside the document engine and does not simulate browser sessions, network timing or a deployment rollback.

A saved digest can predate the current projection rules. The verifier reports exact matches separately for the historical main path (including the first text by file ID when the declared main is unavailable) (before `1b50587fd`), the former script extensions (before `8b98fe98b`), or both. The scripts must still be present as retained text. These checks never change file admission in the application. Unexplained digest differences fail the rehearsal. Records without saved digests have cross-engine comparison only.

For a fixed fixture, set `LIBREPAPER_EXPECTED_HEADS` and `LIBREPAPER_EXPECTED_LABELS` to its independently recorded counts. A fixture expected to contain history fails if its labels disappear. With no expectation a project without history is valid. In comparison mode `LIBREPAPER_EXPECTED_MIGRATION_FINGERPRINT` can pin a trusted synthetic fixture's 64-character lowercase hexadecimal aggregate for a specific seed. Changing IDs, edit schedules or the seed can change that fingerprint. Keep private fixture values out of logs and source control.
