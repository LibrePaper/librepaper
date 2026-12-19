import { motivationFor } from "../annotating.js";
import { passageContext } from "../assistant.js";

/** @typedef {ReturnType<typeof import("./annotations.svelte.js").createAnnotations>["comment"]} Comment */
/** @typedef {Parameters<Comment>[0]} Selection */
/** @typedef {Parameters<Comment>[1]} Annotation */

/** @param {{ mayEdit: () => boolean, mayChat: () => boolean, renderedDigest: () => string, projectDigest: () => string | undefined, comment: (selection: Selection, annotation: Annotation) => void }} options */
export function createAnnotationDraft({ mayEdit, mayChat, renderedDigest, projectDigest, comment }) {
  /** @type {Selection | null} */
  let pending = $state(null);
  /** @type {{ id: string, pending: Selection } | null} */
  let composing = $state(null);

  function renderCurrent() {
    if (mayEdit()) return true;
    const digest = renderedDigest();
    return Boolean(digest && digest === projectDigest());
  }

  // A selection from the page carries what was rendered. The server
  // resolves the passage against its own source when it receives it.
  /** @param {Selection | null | undefined} selector */
  function selectPreview(selector) {
    pending = selector?.exact ? {
      exact: String(selector.exact),
      prefix: String(selector.prefix || ""),
      suffix: String(selector.suffix || ""),
      position: typeof selector.position === "number" && Number.isInteger(selector.position) && selector.position >= 0 ? selector.position : null,
      ...(selector.hint ? { hint: selector.hint } : {}),
      render_digest: mayEdit() ? "" : renderedDigest(),
    } : null;
    return pending;
  }

  /** @param {string} text @param {{ file: string, from: number, to: number }} range */
  function selectSource(text, { file, from, to }) {
    pending = {
      exact: text.slice(from, to),
      ...passageContext(text, from, to),
      position: null,
      render_digest: "",
      source: { file_id: file, start: from, end: to },
    };
  }

  function selectDocument() {
    pending = {
      exact: "",
      prefix: "",
      suffix: "",
      position: null,
      whole: true,
      render_digest: mayEdit() ? "" : renderedDigest(),
    };
  }

  function availability({ whole = false } = {}) {
    if ((!whole && !pending) || !mayChat()) return "unavailable";
    return renderCurrent() ? "ready" : "rendering";
  }

  function open() {
    if (!pending) return null;
    // A fresh id gives each draft its own composer and body.
    composing = { id: crypto.randomUUID(), pending };
    return composing;
  }

  /** @param {Annotation} annotation */
  function submit(annotation) {
    if (!pending || !mayChat()) return "unavailable";
    if (!mayEdit() && pending.render_digest !== projectDigest()) return "moved";
    comment(pending, annotation);
    pending = null;
    return "sent";
  }

  /** @param {string} body */
  function send(body) {
    if (!composing) return "unavailable";
    const held = composing.pending;
    // Keep the original target while typing. After a publish, a fresh
    // selection from the rendered projection allows the draft to be retried.
    const moved = !mayEdit() && held.render_digest !== projectDigest();
    const reselected = moved && pending && pending.render_digest === renderedDigest();
    pending = reselected ? { ...pending } : held;
    const result = submit({ motivation: motivationFor("comment"), body });
    if (result === "sent") composing = null;
    return result;
  }

  function cancel() {
    composing = null;
    pending = null;
  }

  return {
    get pending() { return pending; },
    get composing() { return composing; },
    get renderCurrent() { return renderCurrent(); },
    selectPreview, selectSource, selectDocument, availability, open, submit, send, cancel,
  };
}
