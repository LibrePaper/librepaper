import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { join, basename, dirname, isAbsolute } from "node:path";
import { lstatSync, realpathSync } from "node:fs";

const execute = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));
const formats = ["latex", "typst", "markdown", "quarto"];
const prose = "Keyboard editable prose here.";
function inserted(format) {
  const end = {latex: prose, typst: "*/", markdown: "-->", quarto: "-->"}[format];
  return fixtures[format].replace(end, end + "!");
}
const fixtures = {
  latex: "\\documentclass{article}\n\\begin{document}\n\\section{Intro}\n\nKeyboard editable prose here.% desktop hidden note\n\\textbf{marked text} follows.\n\n\\end{document}\n",
  typst: "= Intro\n\nKeyboard editable prose here./* desktop hidden note */ *marked text* follows.\n",
  markdown: "# Intro\n\nKeyboard editable prose here.<!-- desktop hidden note --> **marked text** follows.\n",
  quarto: "---\ntitle: Desktop trial\nformat: html\n---\n\n# Intro\n\nKeyboard editable prose here.<!-- desktop hidden note --> **marked text** follows.\n",
};


/** Inject only in the private harness index, after prosemirror-check.js. */
export function desktopLinuxScript(endpoint) {
  return `
const handshake = ${JSON.stringify(endpoint)};
const fixtures = ${JSON.stringify(fixtures)};
const prose = ${JSON.stringify(prose)};
const edits = ${JSON.stringify(Object.fromEntries(formats.map(f => [f, inserted(f)])))};
const send = async payload => {
  const response = await fetch(handshake, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  if (!response.ok) throw new Error("Desktop handshake failed: " + response.status);
  const reply = await response.json();
  if (reply.error) throw new Error(reply.error);
};
const wait = async (predicate, description) => {
  const deadline = performance.now() + 15000;
  while (!predicate()) {
    if (performance.now() > deadline) throw new Error("Timed out: " + description);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
};
try {
  if (!window.__LIBREPAPER_DESKTOP__?.version) throw new Error("Desktop shell initialization missing");
  await wait(() => typeof window.mountCustomPaper === "function", "harness module");
  for (const format of ${JSON.stringify(formats)}) {
    const source = fixtures[format];
    await window.mountCustomPaper(format, source);
    await wait(() => document.querySelector(".pm-paper .ProseMirror p"), "mounted editor");
    if (window.currentText() !== source) throw new Error(format + ": mounting changed source");
    const editor = document.querySelector(".pm-paper .ProseMirror");
    editor.focus({ preventScroll: true });
    if (!window.caretAt(prose, prose.length)) throw new Error("Cannot place native input caret");
    const checkFormatting = () => {
      if (!Array.from(editor.querySelectorAll("h1,h2,h3,h4,h5,h6")).some(node => node.textContent === "Intro")) throw new Error(format + ": heading lost");
      if (!Array.from(editor.querySelectorAll("strong,b")).some(node => node.textContent === "marked text")) throw new Error(format + ": adjacent marked text lost");
      if (editor.innerText.includes("desktop hidden note")) throw new Error(format + ": source comment exposed");
      if (document.activeElement !== editor) throw new Error(format + ": exact editor focus lost");
    };
    checkFormatting();
    const keys = [];
    editor.addEventListener("keydown", event => keys.push({ key: event.key, trusted: event.isTrusted }));
    await send({ stage: "type", format });
    const expected = edits[format];
    await wait(() => window.currentText() !== source, format + " native insertion " + editor.innerText);
    if (window.currentText() !== expected) throw new Error(format + " source after typing " + JSON.stringify(window.currentText()));
    if (!keys.some(event => event.key === "!" && event.trusted)) throw new Error(format + ": no trusted native key");
    checkFormatting();
    await send({ stage: "undo", format, source: window.currentText(), focused: editor === document.activeElement });
    await wait(() => window.currentText() === source, format + " native undo");
    checkFormatting();
    await send({ stage: "verified", format, source: window.currentText(), focused: editor === document.activeElement });
  }
  await send({ stage: "done" });
} catch (error) {
  await send({ stage: "failed", error: String(error.message || error) });
}
`;
}

/** Prepare before serving index HTML; inject .script, then await .run(). */
export async function createDesktopLinuxTrial({ origin = process.env.LIBREPAPER_PM_ORIGIN,
  executable = process.env.LIBREPAPER_PM_DESKTOP_BIN || join(root, "desktop/target/debug/librepaper-desktop"), cli = process.env.LIBREPAPER_BIN || join(root, "target/debug/librepaper") } = {}) {
  assert.equal(process.platform, "linux");
  const authority = process.env.XAUTHORITY;
  assert.ok(authority && isAbsolute(authority), "An explicit private XAUTHORITY is required");
  assert.match(basename(dirname(authority)), /^librepaper-x11\.[A-Za-z0-9]{8}$/);
  assert.equal(basename(authority), "Xauthority");
  assert.equal(realpathSync(authority), authority, "XAUTHORITY must not traverse symlinks");
  assert.equal(lstatSync(authority).isFile(), true);
  assert.ok(process.env.DISPLAY, "Private X11 DISPLAY is required");
  assert.ok(executable, "LIBREPAPER_PM_DESKTOP_BIN must name the Tauri shell");
  assert.ok(cli, "LIBREPAPER_BIN must name the CLI");
  const target = new URL(origin);
  assert.equal(target.protocol, "http:");
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(target.hostname), "Only a loopback harness is allowed");
  let child, timer, resolveDone, rejectDone, formatIndex = 0, phase = "type";
  const done = new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
  // The caller may still be preparing its HTTP handler before run() awaits this.
  done.catch(() => {});
  const server = createServer(async (request, response) => {
    if (request.headers.origin !== target.origin) { response.writeHead(403).end(); return; }
    response.setHeader("Access-Control-Allow-Origin", target.origin);
    response.setHeader("Vary", "Origin");
    if (request.method === "OPTIONS") {
      response.setHeader("Access-Control-Allow-Methods", "POST");
      response.setHeader("Access-Control-Allow-Headers", "content-type");
      response.writeHead(204).end(); return;
    }
    if (request.method !== "POST" || request.url !== "/desktop-linux") { response.writeHead(404).end(); return; }
    try {
      let body = "";
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 16384) throw new Error("Oversized desktop handshake");
      }
      const message = JSON.parse(body);
      if (message.stage === "failed") throw new Error(message.error);
      if (message.stage === "done") {
        assert.equal(formatIndex, formats.length);
        resolveDone();
      } else {
        assert.equal(message.format, formats[formatIndex]);
        assert.equal(message.stage, phase);
        if (phase === "type") {
          await execute("xdotool", ["key", "--clearmodifiers", "exclam"]);
          phase = "undo";
        } else if (phase === "undo") {
          assert.equal(message.source, inserted(message.format));
          assert.equal(message.focused, true);
          await execute("xdotool", ["key", "--clearmodifiers", "ctrl+z"]);
          phase = "verified";
        } else {
          assert.equal(message.source, fixtures[message.format]);
          assert.equal(message.focused, true);
          console.log(`Linux Tauri ${message.format}: formatted heading/comment/mark preservation, native insertion, exact source, undo and focus passed`);
          formatIndex++;
          phase = "type";
        }
      }
      response.setHeader("Content-Type", "application/json");
      response.end("{}");
    } catch (error) {
      response.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: error.message }));
      rejectDone(error);
    }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const endpoint = `http://127.0.0.1:${server.address().port}/desktop-linux`;
  let closing;
  const close = () => closing ||= (async () => {
    clearTimeout(timer);
    if (child?.pid && child.exitCode == null && child.signalCode == null) {
      await new Promise(resolve => {
        const force = setTimeout(() => child.kill("SIGKILL"), 3000);
        child.once("exit", () => { clearTimeout(force); resolve(); });
        child.kill("SIGTERM");
      });
    }
    await new Promise(resolve => server.close(resolve));
  })();
  return {
    close,
    script: desktopLinuxScript(endpoint),
    async run() {
      try {
        child = spawn(executable, [], { stdio: ["ignore", "inherit", "inherit"], env: {
          ...process.env, LIBREPAPER_SERVER: target.href, LIBREPAPER_BIN: cli,
          GDK_BACKEND: "x11",
        } });
        child.once("error", rejectDone);
        child.once("exit", (code, signal) => { if (formatIndex < formats.length) rejectDone(new Error(`Tauri exited before completion (${code ?? signal})`)); });
        timer = setTimeout(() => rejectDone(new Error("Linux Tauri trial timed out")), 90000);
        await done;
      } finally {
        await close();
      }
    },
  };
}
