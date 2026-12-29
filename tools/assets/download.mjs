// Download a pinned file, retrying the failures that can pass on their own:
// network errors, unreadable bodies, 429 and 5xx (GitHub sends 503 under load).
// Other statuses such as 404 fail at once, since trying again cannot help.
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// One try. Returns the bytes, or the error and whether a later try may succeed.
async function attempt(url, label, fetch) {
  let response;
  try {
    response = await fetch(url);
  } catch (error) {
    // Node's fetch hides the real reason (ECONNRESET, ENOTFOUND...) in cause.
    return { error: new Error(`${label}: ${url} -> ${error.cause?.message || error.message}`), retry: true };
  }
  if (!response.ok) {
    return { error: new Error(`${label}: ${url} -> ${response.status} ${response.statusText}`), retry: response.status === 429 || response.status >= 500 };
  }
  try {
    return { bytes: Buffer.from(await response.arrayBuffer()) };
  } catch (error) {
    return { error: new Error(`${label}: ${url} -> ${error.cause?.message || error.message}`), retry: true };
  }
}

export async function downloadBytes(url, label, { fetch = globalThis.fetch, wait = pause, delays = [1000, 4000, 10000] } = {}) {
  for (let i = 0; ; i++) {
    const result = await attempt(url, label, fetch);
    if (result.bytes) return result.bytes;
    if (!result.retry || i >= delays.length) throw result.error;
    console.error(`${result.error.message}; trying again in ${delays[i] / 1000} s`);
    await wait(delays[i]);
  }
}
