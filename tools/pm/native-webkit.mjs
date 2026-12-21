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

async function checkNativeQuartoGroups() {
  const paragraph = "Native WebKitGTK group paragraph with a stable editable marker.";
  const body = Array.from({ length: 5_000 }, (_, index) => `${paragraph} ${index + 1}`).join("\n\n");
  const source = `---\ntitle: Native WebKitGTK groups\n---\n\n${body}\n`;
  const files = {
    "_quarto.yml": "project:\n  render: [\"**/*.md\", \"**/*.qmd\"]\nformat:\n  html:\n    theme: none\n",
  };
  await script("return window.mountCustomPaper(arguments[0], arguments[1], 'default', { testFiles: arguments[2] })", ["quarto", source, files]);
  await waitFor("document.querySelector('.compiler-visual[aria-readonly=false]')", "native Q2 Visual");
  await waitFor("document.querySelector('.compiler-visual-window')", "native Q2 paragraph group");
  assert.equal(await script("return window.currentText()"), source, "native groups preserve the source");

  const marker = `${paragraph} 1200`;
  await script("document.querySelectorAll('.compiler-visual-window p')[1199].scrollIntoView({block:'center'})");
  await waitFor("document.querySelector('.pm-app-scroll').scrollTop > 0", "scroll to grouped paragraph");
  assert.equal(await script("return window.caretAt(arguments[0], arguments[0].length)", [marker]), true, "native groups place the caret in a grouped paragraph");
  await press("x");
  await waitFor(`window.currentText().includes(${JSON.stringify(marker + "x")})`, "native grouped edit");
  await press("\uE009z");
  await waitFor(`window.currentText() === ${JSON.stringify(source)}`, "native grouped undo");
  await script("const box=document.querySelector('.pm-app-scroll'); box.scrollTop=box.scrollHeight");
  await waitFor("document.querySelector('.pm-app-scroll').scrollTop > 0", "native grouped scroll");
  console.log("Native WebKitGTK Q2 groups: grouping, caret, edit, undo and scroll passed");
}

try {
  const created = await request("POST", "/session", { capabilities: { alwaysMatch: { browserName: process.env.WEBKIT_BROWSER_NAME || "MiniBrowser" } } });
  sessionId = created.sessionId;
  assert.ok(sessionId, "WebKitWebDriver must create a W3C session");
  await command("POST", "/url", { url: origin });
  await waitFor("typeof window.mountCustomPaper === 'function'", "integrated ProseMirror fixture");
  if (process.env.LIBREPAPER_Q2_VISUAL !== "groups") for (const [format, source] of Object.entries(formats)) {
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
  if (process.env.LIBREPAPER_Q2_VISUAL === "groups") await checkNativeQuartoGroups();
} finally {
  if (sessionId) await request("DELETE", `/session/${sessionId}`).catch(() => {});
}
