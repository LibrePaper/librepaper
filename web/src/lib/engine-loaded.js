// Which renderer modules a worker has loaded. A worker reports each module
// once it is in memory, and `engineLoaded` lets the page wait for that report
// without starting a download of its own.

// Keyed by absolute URL, so a relative module-map address and the absolute
// address a worker reports name the same module.
const loaded = new Map();

function key(address) {
  return new URL(address, globalThis.location?.href).href;
}

function promiseFor(address) {
  const name = key(address);
  if (!loaded.has(name)) {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    loaded.set(name, { promise, resolve });
  }
  return loaded.get(name);
}

/** Records that some worker has the module at `address` loaded. */
export function markEngineLoaded(address) {
  if (!address) return;
  promiseFor(address).resolve();
}

/** Resolves once a worker has the module at `address` loaded. */
export function engineLoaded(address) {
  if (!address) return Promise.resolve();
  return promiseFor(address).promise;
}
