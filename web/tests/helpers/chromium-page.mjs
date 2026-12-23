import { setTimeout as wait } from "node:timers/promises";
import { chromiumTargets, createProtocol } from "./browser-driver.mjs";

export async function waitForChromiumPage(directory, port) {
  // The first launch on a cold CI runner can take well over ten seconds.
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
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

export async function connectChromiumPage(directory, port) {
  const page = await waitForChromiumPage(directory, port);
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const send = createProtocol(socket);
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  return { socket, send, evaluate };
}
