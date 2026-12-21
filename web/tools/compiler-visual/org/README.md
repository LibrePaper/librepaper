# Org browser comparison

In a prepared checkout with generated messages, pinned browser assets and compiler WASM modules, run from `web/` with Chromium available.

```sh
EDITS=100 node tools/compiler-visual/org/bench.mjs > /tmp/org-results.jsonl
```

The default is ten edits per document. Each JSON line describes a fixture, a host typing run or a browser editing scenario. The benchmark opens a local page for each fixture and blocks non-loopback requests. The large fixture repeats the tutorial chapter 200 times. It tests scaling only.

- `equal` counts exact HTML matches between the stock Org binary and the instrumented binary. `workerEqual` compares the production compiler worker with stock. The direct engines receive the same project inputs and title. Direct timings in milliseconds include copying the output. Both direct engines receive the same pre-expanded Org source as stock Preview. The worker handles includes itself. Each warm export appends a distinct revision to the original source so that the worker cannot serve a cached page. `cold` is the first call after direct WASM instantiation, including worker startup for the worker column.
- `validate` includes HTML parsing. `reconcile` measures synchronous ProseMirror reconciliation. `coverage` is the shared policy's initial UTF-8 byte count. `sidecarBytes` measures the packed ABI records.
- Memory values are bytes. The two linear-memory sizes are measured at the end, after any growth. Page heap observations include both direct engines and the projection. The sampled peak is the maximum observed after each edit. The end sample is before disposal and GC. These figures cannot establish process peak or a leak.
- `localDispatch` measures synchronous typing into a mounted editor while compilation is debounced, with exact source and final caret checks. The separate browser cases select visible text directly and use keyboard, checkbox or editor command actions. Compare `pass`, `blocked`, errors and the exact resulting source. A mismatch may be a serialization difference or a wrong write and needs inspection. Blocked edits are coverage gaps. The command exits nonzero for errors, mismatches, caret failures or HTML differences. A blocked compiler edit also fails when the previous host passed the same scenario.

This test mounts editor hosts in Chromium. It does not exercise persistence, collaboration or Reader navigation.

## Local Chromium baseline

With 100 edits on each of six fixtures, both export paths matched stock HTML on all 606 comparisons per path. All 14 compiler editing cases produced the expected source. The older host blocked the link-label edit. No other source mismatches were observed.

| Median in ms | Tutorial | 200 repeated chapters |
| --- | ---: | ---: |
| Local typing, old host | 2.5 | 41.0 |
| Local typing, compiler host | 0.3 | 28.7 |
| Full export with source runs | 0.6 | 5.1 |
| Worker including mapping | 3.4 | 43.5 |
| Validation | 1.3 | 17.7 |
| Reconciliation | 2.1 | 23.7 |

The tutorial used 1,584 bytes of source records. Final WASM memory was 1.25 MiB compared with 1.19 MiB for stock. Both used 2.5 MiB on the large fixture. These timings are local samples under concurrent build load. The large fixture spends most of its time in the browser adapter and editor. Full export remains debounced in the resident worker. Incremental export alone would leave those larger costs in place.
