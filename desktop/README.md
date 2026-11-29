# LibrePaper desktop

Build the app. The build also bundles the CLI:

```sh
# Builds dist/librepaper, copies it to desktop/binaries/ as the sidecar,
# then writes desktop/target/release/librepaper-desktop
make desktop
```

Run it against a local server, with a debug build of the CLI:

```sh
# LIBREPAPER_BIN overrides the librepaper binary the shell starts
LIBREPAPER_SERVER=http://localhost:8080/ LIBREPAPER_BIN=target/debug/librepaper desktop/target/release/librepaper-desktop
```

- `LIBREPAPER_SERVER` replaces the server list in `desktop.json`.
- `LIBREPAPER_BIN` replaces the bundled CLI for one run.
- `--server <URL>` adds a server after a confirmation dialog.
- `--open <URL>` and `--settings` open a page in the running window.
- `--debug` opens the web inspector with each window, on Linux also at `http://127.0.0.1:9222/` for any browser, and logs the environment to desktop.log.
- `librepaper://open?url=<URL>` opens a page the same way as `--open`.
- `librepaper://signin?origin=<O>&code=<C>&attempt=<A>` completes a sign-in that the app started in the system browser. `A` is the 64-hex challenge of that attempt; a link for an earlier attempt is ignored. It is only accepted for a sign-in the app is waiting for, and never adds a server.
