import { LATEX_RELEASE_SHA256 } from "./release-pin.js";
import { sha256Hex } from "../digest.js";

let expectedDigest = LATEX_RELEASE_SHA256;

/** Authenticate the exact release metadata bytes before interpreting them. */
export async function authenticatedRelease(response) {
  const bytes = await response.arrayBuffer();
  if (await sha256Hex(bytes) !== expectedDigest) throw new Error("LaTeX release metadata failed integrity verification");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

// Fixtures replace the trusted digest, never the verification itself.
export const _testing = {
  inject({ digest }) { expectedDigest = digest; },
  reset() { expectedDigest = LATEX_RELEASE_SHA256; },
};
