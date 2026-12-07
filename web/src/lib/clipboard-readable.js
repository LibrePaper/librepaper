// Whether the browser lets the page read the clipboard, which decides whether
// Paste is offered in the source editor.

/// Whether the browser lets the page read the clipboard. False where the API
/// is missing (an insecure page, an old browser); a permission the person has
/// refused is also false. A browser that does not answer the permission query
/// is taken as readable: a refused read greys Paste when it happens.
export async function clipboardReadable(nav = globalThis.navigator) {
  if (typeof nav?.clipboard?.readText !== "function") return false;
  try {
    const status = await nav.permissions?.query({ name: /** @type {PermissionName} */ ("clipboard-read") });
    return status?.state !== "denied";
  } catch {
    return true;
  }
}
