// A newer edit invalidates the running request immediately. Only start its
// replacement once both the quiet period and the old request have ended.
/** @param {(current: () => boolean) => Promise<unknown>} compile */
export function createCompilerBackground(compile, delay = 500) {
  let generation = 0;
  let running = false;
  let ready = false;
  let timer;

  async function drain() {
    if (running || !ready) return;
    running = true;
    ready = false;
    const ticket = generation;
    try {
      await compile(() => generation === ticket);
    } catch {
      // Speculative work has no diagnostics. Preview can retry normally.
    } finally {
      running = false;
      if (ready) void drain();
    }
  }

  function cancel() {
    generation++;
    clearTimeout(timer);
    ready = false;
  }

  function schedule() {
    cancel();
    timer = setTimeout(() => {
      ready = true;
      void drain();
    }, delay);
  }

  return { schedule, cancel };
}
