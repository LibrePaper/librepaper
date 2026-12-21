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
