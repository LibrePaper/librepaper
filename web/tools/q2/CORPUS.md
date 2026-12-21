# Q2 corpus diagnostics

Run from `web/` with the patched Q2 package and Chromium installed. Set
`BROWSER` if the executable is unavailable as `chromium`.

```sh
Q2_ROOT=/path/to/q2 Q2_CORPUS="$HOME/Downloads/corpus" node tools/q2/corpus.mjs
```

The harness selects the 25 largest QMD files and loads bounded, direct
bibliography, citation style, and include dependencies into an isolated browser VFS. It serves
assets over loopback, disables execution, and emits anonymized JSON lines.

For a raw render failure, the harness tries applicable variants in the VFS.
These normalize line endings, remove initial YAML, disable the table of
contents, or remove fenced blocks. Each variant also attempts the editor
path.

The editor audit counts validated writable ranges and reports `wrongRange`
when a writable range points outside the active file or the exact DOM and
source slices differ. The audit performs no writes.

Known raw-render incompatibilities are emitted as `warning` records. These
cover unsupported syntax (`parse`, Q-2-3, Q-2-26, Q-2-56, Q-2-62), remote CSL
styles, and unsupported external filter spawning. A Q-2-62 raw failure with
a mapped editor result is reported as `recovered`. Both outcomes preserve
the variant and editor metrics. Harness failures, unexpected compiler or
capture failures, missing editor maps, parity mismatches, and wrong ranges
are emitted as `error` records and set a nonzero exit status.
