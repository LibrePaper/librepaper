const navigationGeneration = input => Number.isSafeInteger(input.frameGeneration) && input.frameGeneration >= 0
  ? { frameGeneration: input.frameGeneration } : {};

// The document in Preview shares the docs origin with the reader, so its
// postMessage payloads are untrusted even after the usual origin checks.
// Normalize only the small set of values the reader consumes; never stringify
// or recursively walk the sender's object.

const MAX_READY_TEXT = 16_000_000;
const MAX_SELECTION_TEXT = 1_000_000;
const MAX_CONTEXT_TEXT = 4096;
const MAX_ID = 256;
const MAX_HINT_PATH = 1024;
const MAX_HINT_COPIES = 1000;
const MAX_COORDINATE = 10_000_000;
const MAX_SCROLL = 100_000_000;

const finite = (value, min = -MAX_COORDINATE, max = MAX_COORDINATE) =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
const boundedString = (value, max) => typeof value === "string" && value.length <= max;
const plainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function pdfPoint(value) {
  if (!plainObject(value) || !Number.isSafeInteger(value.page) || value.page < 0 || value.page > 1_000_000
      || !finite(value.x, 0, MAX_COORDINATE) || !finite(value.y, 0, MAX_COORDINATE)) return null;
  return { page: value.page, x: value.x, y: value.y };
}

function rectangle(value) {
  if (!plainObject(value) || !finite(value.top) || !finite(value.left)
      || !finite(value.right) || !finite(value.bottom)) return null;
  if (value.right < value.left || value.bottom < value.top) return null;
  return { top: value.top, left: value.left, right: value.right, bottom: value.bottom };
}

// The source lines a selection came from, as the preview reported them. A
// malformed hint is dropped rather than failing the selection it came with.
function sourceHint(value) {
  if (!plainObject(value) || !boundedString(value.path, MAX_HINT_PATH) || !value.path.length
      || !Number.isSafeInteger(value.from_line) || value.from_line < 1
      || !Number.isSafeInteger(value.to_line) || value.to_line < value.from_line) return null;
  const hint = { path: value.path, from_line: value.from_line, to_line: value.to_line };
  // Which copy of repeated words was selected. Both fields or neither: when
  // either is missing or out of range, the lines are kept and the pair dropped.
  const { occurrence, count } = value;
  if (Number.isSafeInteger(occurrence) && Number.isSafeInteger(count)
      && occurrence >= 0 && occurrence < count && count <= MAX_HINT_COPIES) {
    hint.occurrence = occurrence;
    hint.count = count;
  }
  return hint;
}

function selector(value) {
  if (value === null) return null;
  if (!plainObject(value) || !boundedString(value.exact, MAX_SELECTION_TEXT)
      || !value.exact.length || !boundedString(value.prefix, MAX_CONTEXT_TEXT)
      || !boundedString(value.suffix, MAX_CONTEXT_TEXT)) return undefined;
  const result = { exact: value.exact, prefix: value.prefix, suffix: value.suffix };
  if (value.position !== undefined) {
    if (!Number.isSafeInteger(value.position) || value.position < 0 || value.position > MAX_READY_TEXT) return undefined;
    result.position = value.position;
  }
  if (value.hint !== undefined) {
    const hint = sourceHint(value.hint);
    if (hint) result.hint = hint;
  }
  return result;
}

/** Return a minimal, normalized message, or null when its schema is invalid. */
export function validateFrameMessage(input) {
  if (!plainObject(input) || input.librepaper !== true || !boundedString(input.type, 64)) return null;
  switch (input.type) {
    case "ready":
      return boundedString(input.text, MAX_READY_TEXT) ? { type: "ready", text: input.text } : null;
    case "selection": {
      const selected = selector(input.selector);
      if (selected === undefined) return null;
      let rect = null;
      if (input.rect !== undefined && input.rect !== null) {
        rect = rectangle(input.rect);
        if (!rect) return null;
      }
      return { type: "selection", selector: selected, ...(rect ? { rect } : {}) };
    }
    case "caret": {
      if (!Number.isSafeInteger(input.offset) || input.offset < 0 || input.offset > MAX_READY_TEXT) return null;
      let pdf = null;
      if (input.pdf !== undefined && input.pdf !== null) {
        pdf = pdfPoint(input.pdf);
        if (!pdf) return null;
      }
      return { type: "caret", offset: input.offset, pdf, ...navigationGeneration(input) };
    }
    case "click": {
      // A plain click: the text offset under it when there is text, the PDF
      // point when there is a page. At least one of the two.
      let offset = null;
      if (input.offset !== undefined && input.offset !== null) {
        if (!Number.isSafeInteger(input.offset) || input.offset < 0 || input.offset > MAX_READY_TEXT) return null;
        offset = input.offset;
      }
      let pdf = null;
      if (input.pdf !== undefined && input.pdf !== null) {
        pdf = pdfPoint(input.pdf);
        if (!pdf) return null;
      }
      return offset === null && !pdf ? null : { type: "click", offset, pdf, ...navigationGeneration(input) };
    }
    case "pdf-caret": {
      const pdf = pdfPoint(input.pdf);
      return pdf ? { type: "pdf-caret", pdf, ...navigationGeneration(input) } : null;
    }
    case "viewer-state": {
      const namedMode = boundedString(input.mode, 32) && ["auto", "page-width", "page-fit", "page-actual"].includes(input.mode);
      const numericMode = boundedString(input.mode, 32) && /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(input.mode)
        && Number(input.mode) >= 0.1 && Number(input.mode) <= 10;
      if (typeof input.drawn !== "boolean" || (!namedMode && !numericMode)
          || (input.scale !== null && !finite(input.scale, 0, 100))) return null;
      const count = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 100_000;
      let find = null;
      if (input.find !== null) {
        if (!plainObject(input.find) || !Number.isSafeInteger(input.find.current) || !Number.isSafeInteger(input.find.total)
            || input.find.current < 0 || input.find.total < 0 || input.find.total > 10_000
            || input.find.current > input.find.total) return null;
        find = { current: input.find.current, total: input.find.total };
      }
      if (!count(input.page) || !count(input.pages) || typeof input.sidebar !== "boolean"
          || typeof input.spread !== "boolean" || typeof input.invert !== "boolean"
          || typeof input.presenting !== "boolean") return null;
      return {
        type: "viewer-state", drawn: input.drawn, mode: input.mode, scale: input.scale,
        page: input.page, pages: input.pages, sidebar: input.sidebar, spread: input.spread,
        invert: input.invert, presenting: input.presenting, find,
      };
    }
    case "viewer-drawn":
      return Number.isSafeInteger(input.frameGeneration) && input.frameGeneration > 0
        ? { type: "viewer-drawn", frameGeneration: input.frameGeneration } : null;
    case "viewer-find-open":
      return { type: "viewer-find-open" };
    case "annotate":
    case "disarm":
    case "unfocus":
      return { type: input.type };
    case "focus":
      return boundedString(input.id, MAX_ID) && input.id.length ? { type: "focus", id: input.id } : null;
    case "shortcut": {
      // A keystroke the frame saw with Mod+Alt held, passed on so the Reader
      // can run its own shortcut. The key must be present; the code may be
      // missing. Modifier flags are only true when sent as true.
      if (!boundedString(input.key, 32) || !input.key.length) return null;
      if (input.code !== undefined && input.code !== null && !boundedString(input.code, 32)) return null;
      return {
        type: "shortcut",
        key: input.key,
        code: typeof input.code === "string" ? input.code : "",
        ctrlKey: input.ctrlKey === true,
        metaKey: input.metaKey === true,
        altKey: input.altKey === true,
        shiftKey: input.shiftKey === true,
      };
    }
    case "reading-position": {
      // The text offset is null when the frame found no text under the probe
      // point; the PDF point is optional and dropped when it is invalid. A
      // reply with neither is still accepted, as an empty reply: the reader
      // asked for a position and needs every answer, even an empty one, to
      // settle that request. Otherwise a Show in source that got no answer
      // would stay pending and hijack the next automatic reading position.
      // `moved` is false only when sent as false; a reply without it counts as
      // moved, so the source follows the preview.
      const start = input.start;
      if (start !== null && (!Number.isSafeInteger(start) || start < 0 || start > MAX_READY_TEXT)) return null;
      const pdf = pdfPoint(input.pdf);
      return { type: "reading-position", start, pdf, moved: input.moved !== false };
    }
    case "scroll": {
      // Scroll offsets come from the frame's own scroller, so they are only
      // checked for finiteness and a generous bound. A bad bottom is dropped
      // rather than rejecting the whole message.
      if (!finite(input.delta, -MAX_SCROLL, MAX_SCROLL) || !finite(input.top, -MAX_SCROLL, MAX_SCROLL)) return null;
      const bottom = finite(input.bottom, -MAX_SCROLL, MAX_SCROLL) ? input.bottom : undefined;
      const progress = finite(input.progress, 0, 1) ? input.progress : undefined;
      const headings = progress !== undefined && Array.isArray(input.headings) && input.headings.length <= 2
        ? input.headings.flatMap(heading => plainObject(heading) && boundedString(heading.text, 512)
            && heading.text.length && finite(heading.offset, -MAX_SCROLL, MAX_SCROLL)
          ? [{ text: heading.text, offset: heading.offset }]
          : [])
        : [];
      return {
        type: "scroll", delta: input.delta, top: input.top,
        ...(bottom === undefined ? {} : { bottom }),
        ...(progress === undefined ? {} : { progress }),
        ...(headings.length ? { headings } : {}),
      };
    }
    default:
      return null;
  }
}

const RATE = {
  // Ready messages trigger a full text projection and re-anchoring. Charge in
  // million-character units so large documents cannot consume the burst
  // allowance as cheaply as short notes.
  ready: { capacity: 32, refillPerSecond: 2 },
  selection: { capacity: 48, refillPerSecond: 12 },
  // Page changes while scrolling each send one, so this is the roomiest class.
  "viewer-state": { capacity: 48, refillPerSecond: 16 },
  // Frames send at most one scroll per animation frame while scrolling, so
  // this allows a steady 60 per second.
  scroll: { capacity: 60, refillPerSecond: 60 },
  default: { capacity: 40, refillPerSecond: 8 },
};

/**
 * Authenticate and validate messages from the currently mounted document.
 * Budgets are per message class and reset whenever the frame URL changes.
 */
export function createFrameMessageReceiver({
  getFrame, getSrc, getDocsOrigin, onmessage,
  now = () => performance.now(),
  setTimer = (callback, delay) => setTimeout(callback, delay),
  clearTimer = (timer) => clearTimeout(timer),
}) {
  let budgetUrl;
  let buckets = new Map();
  let pending = new Map();
  let timer = null;
  let timerDue = null;
  let generation = 0;
  let disposed = false;

  function cancelPending() {
    generation++;
    if (timer !== null) clearTimer(timer);
    timer = null;
    timerDue = null;
    pending.clear();
  }

  function reset() {
    cancelPending();
    budgetUrl = undefined;
    buckets = new Map();
  }

  // A load may replace the document while preserving the iframe WindowProxy
  // and URL. Drop queued work on every load, but keep the budgets so a hostile
  // same-origin document cannot renew its allowance by navigating itself.
  function frameLoaded() {
    cancelPending();
  }

  function dispose() {
    reset();
    disposed = true;
  }

  function currentTarget() {
    const frame = getFrame?.();
    const src = getSrc?.();
    const docsOrigin = getDocsOrigin?.();
    if (!frame?.contentWindow || typeof src !== "string" || !src || typeof docsOrigin !== "string") return null;
    try {
      const target = new URL(src, globalThis.location?.href);
      const trusted = new URL(docsOrigin, globalThis.location?.href).origin;
      return target.origin === trusted ? { frame, window: frame.contentWindow, url: target.href, origin: target.origin } : null;
    } catch {
      return null;
    }
  }

  function consume(message, time) {
    const rule = RATE[message.type] || RATE.default;
    const previous = buckets.get(message.type) || { tokens: rule.capacity, time };
    const tokens = Math.min(rule.capacity, previous.tokens + Math.max(0, time - previous.time) * rule.refillPerSecond / 1000);
    const cost = message.type === "ready" ? Math.max(1, Math.ceil(message.text.length / 1_000_000)) : 1;
    if (tokens < cost) {
      buckets.set(message.type, { tokens, time });
      return false;
    }
    buckets.set(message.type, { tokens: tokens - cost, time });
    return true;
  }

  function scheduleFlush() {
    if (!pending.size) return;
    const time = now();
    const wait = Math.min(...[...pending].map(([type, entry]) => {
      const rule = RATE[type];
      const previous = buckets.get(type) || { tokens: rule.capacity, time };
      const available = Math.min(rule.capacity, previous.tokens + Math.max(0, time - previous.time) * rule.refillPerSecond / 1000);
      const cost = type === "ready" ? Math.max(1, Math.ceil(entry.message.text.length / 1_000_000)) : 1;
      return Math.max(1, (cost - available) * 1000 / rule.refillPerSecond);
    }));
    const due = time + wait;
    if (timer !== null && timerDue <= due) return;
    if (timer !== null) clearTimer(timer);
    generation++;
    const mine = generation;
    timerDue = due;
    timer = setTimer(() => {
      timer = null;
      timerDue = null;
      if (disposed || mine !== generation) return;
      flushPending();
    }, wait);
  }

  function queue(message, context) {
    // Keep only the newest document projection and selection. Once the rate
    // budget refills, the latest state is more useful than replaying a burst.
    pending.set(message.type, { message, context });
    scheduleFlush();
  }

  function flushPending() {
    if (disposed) return;
    const current = currentTarget();
    if (!current || current.url !== budgetUrl) {
      cancelPending();
      return;
    }
    const time = now();
    for (const [type, entry] of pending) {
      if (entry.context.url !== current.url || entry.context.window !== current.window) {
        pending.delete(type);
        continue;
      }
      if (consume(entry.message, time)) {
        pending.delete(type);
        onmessage?.(entry.message);
      }
    }
    scheduleFlush();
  }

  function receive(event) {
    if (disposed) return false;
    const current = currentTarget();
    if (!current || event.origin !== current.origin || event.source !== current.window) return false;

    // A changed URL is a new document identity. Discard accumulated state so
    // navigation cannot inherit or exhaust another document's allowance.
    if (budgetUrl !== current.url) {
      cancelPending();
      budgetUrl = current.url;
      buckets = new Map();
    }
    const message = validateFrameMessage(event.data);
    if (!message) return false;
    const time = now();
    if (!consume(message, time)) {
      if (message.type === "ready" || message.type === "selection") {
        queue(message, { url: current.url, window: current.window });
        return true;
      }
      return false;
    }
    // A newer in-budget state supersedes anything queued for that class.
    pending.delete(message.type);
    onmessage?.(message);
    return true;
  }

  return { receive, reset, frameLoaded, dispose };
}
