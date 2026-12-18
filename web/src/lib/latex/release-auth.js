import { LATEX_RELEASE_SHA256 } from "./release-pin.js";

/** Authenticate the exact release metadata bytes before interpreting them. */
export async function authenticatedRelease(response) {
  const bytes = await response.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const actual = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  if (actual !== LATEX_RELEASE_SHA256) throw new Error("LaTeX release metadata failed integrity verification");
  return JSON.parse(new TextDecoder().decode(bytes));
}
