import type { Entry, Host } from "./types";

/** Publish an explicitly shared Quarto run through the bridge. */
export async function shareResults(host: Host, file: Entry, bytes: Uint8Array, source: string): Promise<void> {
  try {
    await host.rpc("publishResults", {
      file: file.id,
      source,
      html: new TextDecoder().decode(bytes),
    });
  } catch (error) {
    const message = String((error as { message?: unknown })?.message || error);
    // Older bridge binaries predate result publishing.  A local run remains
    // useful in that case, so report the capability mismatch without turning
    // a successful preview into a failed command.
    if (/unknown method|unavailable|publishresults/i.test(message)) {
      throw new Error("Update the LibrePaper CLI to share run results.");
    }
    throw error;
  }
}
