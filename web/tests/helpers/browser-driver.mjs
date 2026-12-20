// Headless Firefox (BiDi) and Chromium (CDP) for local browser checks.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { requireChromiumExecutable } from "./browser-executable.mjs";

export const pause = (ms) => new Promise((done) => setTimeout(done, ms));

function hasExited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

function waitForExit(child, timeout) {
  if (hasExited(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    let timer;
    const finish = (exited) => {
      clearTimeout(timer);
      child.removeListener("exit", onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    child.once("exit", onExit);
    timer = setTimeout(() => finish(false), timeout);
    if (hasExited(child)) finish(true);
  });
}

// Managed Chromium inherits the worker's group so the runner can stop it.
const managedChildren = new WeakSet();

function signalBrowser(child, signal) {
  if (!child.pid) return;
  if (managedChildren.has(child)) {
    if (!hasExited(child)) child.kill(signal);
    return;
  }
  // Existing detached browsers lead their own process groups.
  try { process.kill(-child.pid, signal); }
  catch (error) {
    if (error.code !== "ESRCH") throw error;
    child.kill(signal);
  }
}

export async function stopBrowserProcess(child) {
  if (!child) return;
  if (!hasExited(child)) {
    const graceful = waitForExit(child, 5000);
    signalBrowser(child, "SIGTERM");
    if (!(await graceful || hasExited(child))) {
      const forced = waitForExit(child, 2000);
      signalBrowser(child, "SIGKILL");
      if (!(await forced || hasExited(child))) throw new Error("Chromium did not exit after SIGTERM and SIGKILL");
    }
  }
  // Helpers can outlive the main process and keep writing into the profile.
  signalBrowser(child, "SIGKILL");
}

// Chromium may still be flushing its profile just after exit; retry the removal.
export function removeTemporary(path) {
  // The managed runner removes TMPDIR after killing the worker group; helpers may still write until then.
  if (managedChromium) return;
  rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}

export async function until(label, test, timeout = 60000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await test();
      if (value) return value;
    } catch (error) { last = error; }
    await pause(150);
  }
  throw new Error(`${label} timed out${last ? `: ${last.message}` : ""}`);
}

export function createProtocol(socket) {
  let serial = 0;
  const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    const job = pending.get(message.id);
    if (!job) return;
    pending.delete(message.id);
    clearTimeout(job.timer);
    message.error || message.type === "error"
      ? job.reject(new Error(JSON.stringify(message))) : job.resolve(message.result);
  });
  return (method, params = {}, sessionId, timeoutMs = 60000) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}

function bidiValue(remote) {
  if (!remote || typeof remote !== "object" || !("type" in remote)) return remote;
  if (remote.type === "undefined") return undefined;
  if (remote.type === "null") return null;
  if (remote.type === "array") return remote.value.map(bidiValue);
  if (remote.type === "object") {
    return Object.fromEntries(remote.value.map(([key, value]) => [key, bidiValue(value)]));
  }
  return remote.value;
}

// A port the OS has just confirmed free on loopback.
function freeLoopbackPort() {
  return new Promise((done, fail) => {
    const listener = createServer();
    listener.once("error", fail);
    listener.listen(0, "127.0.0.1", () => {
      const { port } = listener.address();
      listener.close((error) => error ? fail(error) : done(port));
    });
  });
}

export async function browser(name, directory, port) {
  try {
    return await launch(name, directory, port);
  } catch (error) {
    // A launch that never answers on CI is the runner, not the test; try once more on a fresh port and profile.
    if (!/ startup timed out/.test(String(error?.message))) throw error;
    return launch(name, `${directory}-retry`, await freeLoopbackPort());
  }
}

const managedChromium = process.env.LIBREPAPER_BROWSER_MANAGED === "1";

export function spawnChromium(directory, port, args) {
  const activePortFile = join(directory, "DevToolsActivePort");
  if (managedChromium) rmSync(activePortFile, { force: true });
  const child = spawn(requireChromiumExecutable(), [
    ...args,
    `--user-data-dir=${directory}`,
    `--remote-debugging-port=${managedChromium ? 0 : port}`,
    "about:blank",
  ], { stdio: "ignore", detached: !managedChromium });
  if (managedChromium) managedChildren.add(child);
  return child;
}

async function chromiumDebugInfo(directory, port, endpoint) {
  if (managedChromium) {
    const [activePort] = readFileSync(join(directory, "DevToolsActivePort"), "utf8").split("\n");
    if (!/^\d+$/.test(activePort)) throw new Error("Chromium has not published a debugging port");
    port = Number(activePort);
  }
  return (await fetch(`http://127.0.0.1:${port}/${endpoint}`)).json();
}

export function chromiumTargets(directory, port) {
  return chromiumDebugInfo(directory, port, "json");
}

async function launch(name, directory, port) {
  mkdirSync(directory, { recursive: true });
  const child = name === "firefox"
    ? spawn(name, ["--headless", "--no-remote", "--profile", directory, "--remote-debugging-port", String(port)],
      { stdio: "ignore", detached: true })
    : spawnChromium(directory, port, ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--disable-features=BackForwardCache", "--lang=en-US", ...(process.env.LIBREPAPER_BROWSER_IGNORE_CERT_ERRORS === "1" ? ["--ignore-certificate-errors"] : [])]);
  let spawnError;
  child.on("error", (error) => { spawnError = error; });
  let socket;
  try {
    await until(`${name} startup`, async () => {
      if (spawnError) throw spawnError;
      const endpoint = name === "firefox" ? `ws://127.0.0.1:${port}/session`
        : (await chromiumDebugInfo(directory, port, "json/version")).webSocketDebuggerUrl;
      socket = new WebSocket(endpoint);
      await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
      return true;
    }, 20000);
    const send = createProtocol(socket);
    const close = async () => {
      socket.close();
      await stopBrowserProcess(child);
    };
    if (name === "firefox") {
      await send("session.new", { capabilities: {} });
      const { context } = await send("browsingContext.create", { type: "tab" });
      const evaluate = async (expression, frame = context) => {
        const result = await send("script.evaluate", { expression, target: { context: frame }, awaitPromise: true });
        if (result.type === "exception") throw new Error(result.exceptionDetails.text);
        return bidiValue(result.result);
      };
      return {
        close, evaluate,
        setCookie: (name, value) => evaluate(`document.cookie = ${JSON.stringify(`${name}=${value}; path=/`)}`),
        // A wide enough viewport so the reader's split layout (source beside
        // the document) is what renders -- a narrow one falls back to a
        // single pane, same as a real browser window this size would.
        resize: (width, height) => send("browsingContext.setViewport", { context, viewport: { width, height } }),
        navigate: (url) => send("browsingContext.navigate", { context, url, wait: "complete" }),
        frameEvaluate: async (expression, depth = 1) => {
          const tree = await send("browsingContext.getTree", { root: context });
          let node = tree.contexts[0];
          for (let level = 0; level < depth; level++) node = node?.children?.[0];
          return node ? evaluate(expression, node.context) : null;
        },
        text: async () => {
          const tree = await send("browsingContext.getTree", { root: context });
          const frame = tree.contexts[0].children?.[0]?.context;
          return frame ? evaluate("document.body.innerText", frame) : "";
        },
        insert: async (text, replace = false) => {
          await evaluate('document.querySelector(".cm-content").focus()');
          const down = (value) => ({ type: "keyDown", value });
          const up = (value) => ({ type: "keyUp", value });
          await send("input.performActions", { context, actions: [{ type: "key", id: "keyboard", actions: [
            down("\uE009"), down(replace ? "a" : "\uE011"), up(replace ? "a" : "\uE011"), up("\uE009"),
            ...Array.from(text).flatMap((c) => [down(c === "\n" ? "\uE007" : c), up(c === "\n" ? "\uE007" : c)]),
          ] }] });
        },
      };
    }
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const command = (method, params) => send(method, params, sessionId);
    await command("Page.enable");
    const evaluate = async (expression, contextId) => {
      const result = await command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, ...(contextId ? { contextId } : {}) });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    };
    const frames = new Map();
    const getFrameCommand = async () => {
      const { frameTree } = await command("Page.getFrameTree");
      const frameId = frameTree.childFrames?.[0]?.frame.id;
      const currentUrl = await evaluate('document.querySelector("iframe[title=Document]")?.src');
      const { targetInfos } = await send("Target.getTargets");
      const target = targetInfos.find((one) => one.type === "iframe" && one.targetId === frameId)
        || targetInfos.find((one) => one.type === "iframe" && one.url === currentUrl);
      if (!target) return null;
      if (!frames.has(target.targetId)) frames.set(target.targetId, (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true })).sessionId);
      const frameSession = frames.get(target.targetId);
      return async (method, params, timeout) => {
        try {
          return await send(method, params, frameSession, timeout);
        } catch (error) {
          if (frames.get(target.targetId) === frameSession) frames.delete(target.targetId);
          throw error;
        }
      };
    };
    return {
      close, evaluate, command, getFrameCommand,
      setCookie: (name, value, url) => command("Network.setCookie", { name, value, url }),
      frameEvaluate: async (expression) => {
        const frameCommand = await getFrameCommand();
        if (!frameCommand) return null;
        const result = await frameCommand("Runtime.evaluate", { expression, returnByValue: true }, 5000);
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
        return result.result.value;
      },
      // A window the page opened -- a popup -- found by a substring of its
      // URL; null while there is none. Same attach-once pattern as a frame.
      popupEvaluate: async (urlPart, expression) => {
        const { targetInfos } = await send("Target.getTargets");
        const target = targetInfos.find((one) => one.type === "page" && one.targetId !== targetId && one.url.includes(urlPart));
        if (!target) return null;
        if (!frames.has(target.targetId)) frames.set(target.targetId, (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true })).sessionId);
        const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, frames.get(target.targetId));
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
        return result.result.value;
      },
      // Evaluate as if a person had just clicked: what a popup blocker needs
      // to see before `window.open` is allowed.
      evaluateWithGesture: async (expression) => {
        const result = await command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
        return result.result.value;
      },
      resize: (width, height) => command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }),
      navigate: async (url) => {
        const navigation = await command("Page.navigate", { url });
        if (navigation.errorText) throw new Error(navigation.errorText);
        if (navigation.loaderId) await until("navigation complete", async () => {
          const { frameTree } = await command("Page.getFrameTree");
          return frameTree.frame.loaderId === navigation.loaderId
            && await evaluate('document.readyState === "complete"');
        });
        return navigation;
      },
      text: async () => {
        // Chromium may keep an earlier navigation's iframe target alive in
        // its back/forward cache. Match the full active URL (including its
        // fresh capability token), not merely the document slug.
        const currentUrl = await evaluate('document.querySelector("iframe[title=Document]")?.src');
        const { frameTree } = await command("Page.getFrameTree");
        const frameId = frameTree.childFrames?.[0]?.frame.id;
        const { targetInfos } = await send("Target.getTargets");
        const target = targetInfos.find((one) => one.type === "iframe" && one.targetId === frameId)
          || targetInfos.find((one) => one.type === "iframe" && one.url === currentUrl);
        if (target) {
          if (!frames.has(target.targetId)) frames.set(target.targetId, (await send("Target.attachToTarget", { targetId: target.targetId, flatten: true })).sessionId);
          // A navigation may retire this target between lookup and reading.
          // Let the caller retry rather than consuming its entire deadline.
          let result;
          try { result = await send("Runtime.evaluate", { expression: "document.body.innerText", returnByValue: true }, frames.get(target.targetId), 5000); }
          catch (error) { frames.delete(target.targetId); throw error; }
          if (result.exceptionDetails) {
            frames.delete(target.targetId);
            throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
          }
          return result.result.value || "";
        }
        if (!frameId) return "";
        const { executionContextId } = await command("Page.createIsolatedWorld", { frameId, worldName: "typst-check" });
        return evaluate("document.body.innerText", executionContextId);
      },
      insert: async (text, replace = false) => {
        const value = JSON.stringify(String(text));
        const inserted = await evaluate(`(() => {
          const editor = document.querySelector(".cm-content");
          if (!editor) throw new Error("missing CodeMirror editor");
          editor.focus();
          const selection = getSelection();
          selection.removeAllRanges();
          const range = document.createRange();
          range.selectNodeContents(editor);
          if (!${Boolean(replace)}) range.collapse(true);
          selection.addRange(range);
          return document.execCommand("insertText", false, ${value});
        })()`);
        if (inserted) return;
        // Some Chromium builds disable execCommand for a contenteditable
        // editor. Fall back to protocol key events, including explicit Enter
        // events so source newlines are retained.
        for (const [index, line] of String(text).split("\n").entries()) {
          if (line) await command("Input.insertText", { text: line });
          if (index + 1 < String(text).split("\n").length) {
            await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
            await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
          }
        }
      },
    };
  } catch (error) { socket?.close(); signalBrowser(child, "SIGKILL"); throw error; }
}
