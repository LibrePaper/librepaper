import { setTimeout as wait } from "node:timers/promises";
import { chromiumTargets } from "./browser-driver.mjs";

export async function waitForChromiumPage(directory, port) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const browserInfo = await chromiumTargets(directory, port);
      const page = browserInfo.find((target) => target.type === "page" && target.webSocketDebuggerUrl);
      if (page) return page;
    } catch {
      // Chromium may not be ready to serve the target list yet.
    }
    await wait(100);
  }
  throw new Error("Chromium did not expose a page target");
}
