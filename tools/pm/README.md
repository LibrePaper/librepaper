# ProseMirror source helpers

This directory tests the shared source planners in `web/src/lib/compiler-visual/source/`
and supplies browser helpers for the application’s end-to-end suite. The standalone historical editor and its browser-only trials have
been removed.

The inventory and fidelity scripts inspect the shared source helpers against
the fixture corpus. Run them from the repository root when working on those
helpers.

```sh
node tools/pm/v2-inventory.mjs
node tools/pm/v2-fidelity.mjs --json
```

Run focused tests with `node --test tools/pm/<helper>.test.mjs`. Current
application browser coverage lives under `web/tests/e2e/`.
