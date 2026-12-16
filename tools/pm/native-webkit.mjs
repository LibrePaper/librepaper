import assert from "node:assert/strict";

const endpoint = (process.env.WEBKIT_WEBDRIVER_URL || "http://127.0.0.1:4444").replace(/\/$/, "");
const origin = process.env.LIBREPAPER_PM_ORIGIN;
assert(origin, "Use LIBREPAPER_PM_NATIVE_WEBKIT=1 in prosemirror-browser.mjs");
const formats = {
  latex: String.raw`\documentclass{article}
\begin{document}
\section{Intro}
Keyboard editable prose here.
\end{document}`,
  typst: "= Intro\n\nKeyboard editable prose here.",
  markdown: "# Intro\n\nKeyboard editable prose here.",
  quarto: "---\ntitle: Intro\n---\n\n# Intro\n\nKeyboard editable prose here.",
};
let sessionId;

async function request(method, path, body) {
  const response = await fetch(`${endpoint}${path}`, { method, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.value?.error) throw new Error(`WebDriver ${method} ${path}: ${payload.value?.message || response.statusText}`);
  return payload.value;
}
const command = (method, path, body) => request(method, `/session/${sessionId}${path}`, body);
const script = (source, args = []) => command("POST", "/execute/sync", { script: source, args });
async function waitFor(expression, label) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await script(`return (${expression})`, [])) return;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function press(value) {
  await command("POST", "/actions", { actions: [{ type: "key", id: "keyboard", actions: [...value].map(key => ({ type: "keyDown", value: key } )).concat([...value].reverse().map(key => ({ type: "keyUp", value: key }))) }] });
}

try {
  const created = await request("POST", "/session", { capabilities: { alwaysMatch: { browserName: process.env.WEBKIT_BROWSER_NAME || "MiniBrowser" } } });
  sessionId = created.sessionId;
  assert.ok(sessionId, "WebKitWebDriver must create a W3C session");
  await command("POST", "/url", { url: origin });
  await waitFor("typeof window.mountCustomPaper === 'function'", "integrated ProseMirror fixture");
  for (const [format, source] of Object.entries(formats)) {
    await script("return window.mountCustomPaper(arguments[0], arguments[1])", [format, source]);
    await waitFor("document.querySelector('.pm-paper .ProseMirror p')", `${format} paragraph`);
    const original = await script("return window.currentText()");
    assert.equal(original, source, `${format}: fixture preserves input source`);
    assert.equal(await script("return window.caretAt('Keyboard editable prose here.', 'Keyboard editable prose here.'.length)"), true, `${format}: caretAt selects target prose`);
    await press("!");
    await waitFor("window.currentText().includes('prose here.!')", `${format} native key edit`);
    assert.equal(await script("return window.currentText()"), source.replace("prose here.", "prose here.!"), `${format}: native key source mapping`);
    await press("\uE009z");
    await waitFor(`window.currentText() === ${JSON.stringify(source)}`, `${format} undo`);
    assert.equal(await script("return !!document.activeElement?.closest('.pm-paper')"), true, `${format}: undo leaves editor focused`);
    console.log(`Native WebKit ${format}: mount, native key edit, source mapping, undo and focus passed`);
  }
} finally {
  if (sessionId) await request("DELETE", `/session/${sessionId}`).catch(() => {});
}
