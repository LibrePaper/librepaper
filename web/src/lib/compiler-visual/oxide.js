import { snapshot } from "./contract.js";

// Enable only in a local test build with an explicitly configured loopback bridge.
export async function oxidePage(project) {
  const endpoint = import.meta.env?.LP_OXIDE;
  if (!endpoint || !["localhost", "127.0.0.1"].includes(globalThis.location?.hostname)) return null;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") return null;
    const { main, active = main, texts } = project;
    const response = await fetch(new URL("/compile", url), {
      method: "POST", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ main, active, texts }),
    });
    if (!response.ok) return null;
    const { html, files, nodes, oxideRanges } = await response.json();
    if (typeof html !== "string" || !Array.isArray(files) || !Array.isArray(nodes)) return null;
    return { html, oxideRanges, map: { version: 1, snapshot: snapshot({ main, active, texts }), files, nodes } };
  } catch {
    return null;
  }
}
