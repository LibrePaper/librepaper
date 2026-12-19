// Serializes renders, coalesces automatic previews into the newest request,
// and runs explicit compiles in the order they were requested. It also owns
// the ordering used to reject results for an earlier view or source change.
/** @param {{navigation: () => number, source: () => number, main: () => string,
 * render: (ticket: number) => Promise<void>, onIdle?: () => void}} options */
export function createRenderCoordinator({ navigation, source, main, render, onIdle = () => {} }) {
  let issued = 0;
  let committed = 0;
  let running = false;
  let queued = false;
  /** @type {Array<() => void>} */
  const manuals = [];

  /** @param {number} ticket */
  async function execute(ticket, paint = render) {
    running = true;
    try {
      await paint(ticket);
    } finally {
      running = false;
      const manual = manuals.shift();
      if (manual) manual();
      else if (queued) {
        queued = false;
        void execute(issued);
      } else {
        onIdle();
      }
    }
  }

  function request() {
    issued += 1;
    if (running) {
      queued = true;
      return Promise.resolve();
    }
    return execute(issued);
  }

  /** @param {(ticket: number) => Promise<void>} paint */
  function requestManual(paint) {
    const ticket = ++issued;
    // The explicit capture already covers an automatic preview requested
    // before it. An edit after this capture can still queue a new preview.
    queued = false;
    if (!running) return execute(ticket, paint);
    return new Promise((resolve, reject) => {
      manuals.push(() => { execute(ticket, paint).then(resolve, reject); });
    });
  }

  return {
    request,
    requestManual,
    invalidate() { issued += 1; },
    // The frame now shows something newer than any render that is running or
    // queued, so they are all superseded.
    claim() {
      queued = false;
      issued += 1;
      committed = issued;
    },
    superseded({ ticket, capturedNavigation, capturedSource, strictSource, capturedMain }) {
      return ticket <= committed ||
        capturedNavigation !== navigation() ||
        (strictSource && capturedSource !== source()) ||
        capturedMain !== main();
    },
    commit(ticket) {
      if (ticket <= committed) return false;
      committed = ticket;
      return true;
    },
    isCommitted: (ticket) => ticket === committed,
    isNewer: (ticket) => ticket > committed,
    atLeastCommitted: (ticket) => ticket >= committed,
    get committed() { return committed; },
    get running() { return running; },
    get queued() { return queued || manuals.length > 0; },
    get manualQueued() { return manuals.length > 0; },
  };
}
