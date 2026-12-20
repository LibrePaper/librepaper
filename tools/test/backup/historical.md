Run `node tools/test/backup/historical.mjs --sanitized-bundle /path/to/bundle /path/to/librepaper` as an unprivileged local user with PostgreSQL CLI tools on PATH. Stage a sanitized historical CLI backup directory (manifest, database dump and objects) first. The flag is an operator assertion of sanitization; this harness does not redact backups. PostgreSQL refuses running as root.

Both modes require `LIBREPAPER_HISTORY_VERIFIER` to point to the prebuilt Rust test executable. Build it separately and use the emitted executable path:

```sh
cargo test --locked -p librepaper --test backup_drill_verify --no-run --message-format=json | jq -r 'select(.target.name=="backup_drill_verify" and .executable!=null)|.executable'
export LIBREPAPER_HISTORY_VERIFIER=/absolute/path/to/backup_drill_verify
```

The harness creates a private UTF8 PostgreSQL cluster with only a Unix socket, rejects manifests listing missing objects, restores through the existing CLI, and runs `historical_copy_replays` through the verifier. A successful verifier exit and a positive replay count are required. The verifier receives only the restricted local environment and the private socket location. The harness removes the cluster and restored files afterward; a failed PostgreSQL shutdown retains its private directory to avoid deleting a running cluster. Output is limited to pass/fail, with no document or credential details. This qualifies restore integrity and historical document replay, not login or browser editing. No application service is started or signing keys recovered.

Authorized operators can explicitly run `node tools/test/backup/historical.mjs --latest-restic /path/to/librepaper` with installed restic and an existing read-only operator environment. No repository is configured by this script. This mode selects and pins the newest snapshot containing `/librepaper-backup.tar`, uses `--no-lock --no-cache`, and streams only `var/backups/librepaper/current` from its archive into a private temporary directory. Signing keys and configuration are not extracted. Both subprocess statuses must succeed; temporary extracted data is removed on success or failure. No SSH is used. Do not run this mode during development or against production without operator authorization. The sanitized-bundle mode does not contact restic.
