// Settles as `work` does, or rejects with an AbortError as soon as `signal`
// fires. The work itself is not stopped: a worker cannot be interrupted, so
// its result is simply not waited for. With no signal, `work` is returned as it is.
export function unlessAborted(work, signal) {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
    // The work's own failure is handled here, so a failure after an abort is not an unhandled rejection.
    const settle = (done) => (value) => {
      signal.removeEventListener("abort", onAbort);
      done(value);
    };
    work.then(settle(resolve), settle(reject));
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
}
