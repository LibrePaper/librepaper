# Browser asset mirrors

The server binary embeds pins, not renderer binaries or LaTeX files. Browsers
fetch every pinned asset from the mirror in `[assets].mirror`; the default
is [`DEFAULT_ASSET_MIRROR`](../../crates/librepaper-base/src/config/mod.rs).
The official production config points to an OVH bucket in `bhs`.

- `assets.lock` pins the WASM modules, the Visual glue, the editor fonts and one LaTeX release.
  Each WASM pin names a GitHub repository, tag, and SHA-256. Font pins name the
  `editor-fonts` repository. The LaTeX pin names a
  `wasm-latex` release tag and the SHA-256 of its `MANIFEST.json`.
- The published keys are `wasm/<sha256>/<module>.wasm`,
  `fonts/<sha256>/<font>.woff2` and
  `latex/<sha256>/<release files>`. LaTeX `release.json` uses format 2; its
  engine records and bundle index identify the files in that release.
  Copy `release.json` byte for byte. The browser checks its SHA-256 against
  `web/src/lib/latex/release-pin.js` before parsing it. Even reformatting
  the JSON breaks this check.
- `node tools/assets/pins.mjs fetch` verifies pinned module, font and CodeMirror source bytes.
  It writes WASM to `web/wasm/`, fonts to `web/fonts/`, the Visual glue to `web/glue/` and the binding
  to ignored build output under `web/vendor/`.

## Visual compilers and glue

The Visual compilers are the `visual-*.wasm` files of the `wasm-visual` release, pinned
in `assets.lock` with the prefix `wasm`. They are published as `wasm/<sha256>/visual-<name>.wasm`,
and the page map names them without `.wasm`, as `visual-markdown`.

`visual-glue.json` is the JavaScript and CSS around them, with their licences and notices,
as one JSON object. It is pinned in `assets.lock` with the prefix `glue`. The web build reads it from
`web/glue/`, which git ignores. It is not on the mirror and no page is given its URL: a worker
script has to load from the app's own address. `tools/assets/mirror` neither stages nor accepts
the `glue` prefix.

## Release order

Update only the pins for assets that changed; an application release does not
require new renderer and LaTeX releases.
If both `assets.lock` and `web/src/lib/latex/release-pin.js` are unchanged, there is no mirror update to publish.

1. For each changed release repository (a renderer or `editor-fonts`), publish
   its tagged release, then update that repository's rows. For example:

   ```sh
   node tools/assets/pins.mjs update release --repo wasm-markdown --tag vX.Y.Z
   ```

2. For a changed LaTeX distribution, build and tag the release in the
   `wasm-latex` repository, then create its mirror directory. From this repo,
   `tools/assets/mirror build` runs that repository's `make mirror` target.
   Pin the single release directory:

   ```sh
   node tools/assets/pins.mjs update latex
   ```

   Commit the generated `web/src/lib/latex/release-pin.js` alongside any changes to `assets.lock`.
   Both commands default to `../wasm-latex/mirror`. For another directory,
   pass its path to `pins update latex` and set `MIRROR` for `mirror build`,
   `check`, and `publish`.
3. Fetch the pinned renderer modules, fonts and binding, then check the local LaTeX
   mirror:

   ```sh
   node tools/assets/pins.mjs fetch
   tools/assets/mirror check
   ```

   `update latex` requires exactly one 64-character release directory whose
   name matches the manifest digest.
4. Run `tools/assets/mirror publish --dry-run`. It validates both local
   mirrors, checks GitHub release visibility, and runs the Chromium tutorial
   smoke without loading credentials or changing the bucket. Resolve failures,
   then run `tools/assets/mirror publish` to upload.

   When only a wasm module or font pin moved, run
   `tools/assets/mirror publish --no-latex` instead. It publishes the pinned
   files alone and skips the LaTeX check, smoke test and upload, so `MIRROR`
   is not needed.
5. Commit the reviewed `assets.lock` pin changes and build/deploy a server
   binary with those pins. Publish assets before deploying that binary.

## Publishing requirements

- The publisher validates files before upload, configures bucket CORS, probes
  public reads, uploads WASM then LaTeX, and checks object metadata and private
  bucket listing. Each LaTeX `release.json` is uploaded last.
- Objects are public-read, content-addressed, cached immutable, and append-only;
  the publisher never deletes them.
- Even a dry run needs network access, Rust, Bun, Node.js, Chromium, and
  PostgreSQL: it checks release URLs and builds/runs the tutorial smoke test.
- Set `LIBREPAPER_TEST_POSTGRES_URL` for an existing test database; otherwise
  Docker starts a temporary PostgreSQL container.
- Real uploads need AWS CLI v2 (or Nix) and credentials from the environment
  or SOPS.

- SOPS file: `tools/deploy/keys.yaml`. Keys: `LIBREPAPER_MIRROR_S3_ENDPOINT`, `LIBREPAPER_MIRROR_S3_REGION`,
  `LIBREPAPER_MIRROR_S3_ACCESS_KEY_ID`, `LIBREPAPER_MIRROR_S3_SECRET_ACCESS_KEY`, `LIBREPAPER_MIRROR_S3_BUCKET`.
- Credentials come from `tools/deploy/keys.yaml` via SOPS. Set `LIBREPAPER_AGE_KEY_CMD` to a command that prints your personal age identity (for example `age --decrypt ~/.config/sops/age/identity.age`) when `SOPS_AGE_KEY_CMD` points at a machine key; the identity is unlocked once.
- Overrides: `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `AWS_ACCESS_KEY_ID`,
  `AWS_SECRET_ACCESS_KEY`. Set `S3_PUBLIC_BASE_URL` for a custom endpoint or region.
- Use a dedicated OVH S3 user; let the publisher create the bucket under that
  identity so it has the ownership required to set CORS.

## Host a copy

Set the server config to a base HTTPS URL. The host must serve the pinned paths
and allow browser CORS `GET` and `HEAD` requests.

```toml
[assets]
mirror = "https://host/"
```

Check a hosted LaTeX release with `tools/assets/mirror check
https://host/latex/<sha256>/`.
