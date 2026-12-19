import { setTimeout as wait } from "node:timers/promises";

export async function waitForChromiumPage(port) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const browserInfo = await fetch(`http://127.0.0.1:${port}/json`).then((answer) => answer.json());
      const page = browserInfo.find((target) => target.type === "page" && target.webSocketDebuggerUrl);
      if (page) return page;
    } catch {
      // Chromium may not be ready to serve the target list yet.
    }
    await wait(100);
  }
  throw new Error("Chromium did not expose a page target");
}
