import assert from "node:assert/strict";
import { unlessAborted } from "../../src/lib/unless-aborted.js";

const flush = () => new Promise((resolve) => setImmediate(resolve));

// Resolves and rejects as the work does.
{
  const signal = new AbortController().signal;
  assert.equal(await unlessAborted(Promise.resolve(3), signal), 3);
  await assert.rejects(unlessAborted(Promise.reject(new Error("boom")), signal), { message: "boom" });
}

// With no signal the work is returned as it is.
{
  const work = Promise.resolve(4);
  assert.equal(unlessAborted(work, undefined), work);
  assert.equal(unlessAborted(work, null), work);
}

// The signal firing first rejects with an AbortError; the work is not waited for.
{
  const controller = new AbortController();
  let finish;
  const work = new Promise((resolve) => { finish = resolve; });
  const result = unlessAborted(work, controller.signal);
  controller.abort();
  await assert.rejects(result, { name: "AbortError" });
  finish("late");
  await flush();
}

// A signal that is already aborted rejects at once.
{
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(unlessAborted(new Promise(() => {}), controller.signal), { name: "AbortError" });
}

// A failure of the abandoned work is not an unhandled rejection.
{
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  const controller = new AbortController();
  let fail;
  const work = new Promise((_resolve, reject) => { fail = reject; });
  const result = unlessAborted(work, controller.signal);
  controller.abort();
  await assert.rejects(result, { name: "AbortError" });
  fail(new Error("later"));
  await flush();
  await flush();
  process.off("unhandledRejection", onUnhandled);
  assert.deepEqual(unhandled, []);
}

// The listener is removed when the work settles.
{
  const controller = new AbortController();
  const signal = controller.signal;
  const listeners = new Set();
  const add = signal.addEventListener.bind(signal);
  const drop = signal.removeEventListener.bind(signal);
  signal.addEventListener = (type, listener, options) => { listeners.add(listener); add(type, listener, options); };
  signal.removeEventListener = (type, listener, options) => { listeners.delete(listener); drop(type, listener, options); };
  assert.equal(await unlessAborted(Promise.resolve(1), signal), 1);
  assert.equal(listeners.size, 0, "no listener is left on the signal");
}
