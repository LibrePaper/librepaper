import assert from "node:assert/strict";
import { until } from "../../web/tests/helpers/deployment.mjs";

const instrumentedPages = new WeakSet();
const readSource = page => page.evaluate(() => document.querySelector(".pm-paper")?.visualEditor?.getSource() ?? null);

// A compiler can join several source lines into one paragraph. Home would
// then target the start of the rendered line, which also depends on wrapping.
export async function placeWritingCaret(editor, text, within = 0) {
  const paragraph = editor.locator("p").filter({ hasText: text }).first();
  await paragraph.waitFor({ state: "visible" });
  // Reacquire the passage if a peer decoration replaces its text node.
  // Both authors must have the native and PM caret before transport is held.
  await until("Visual caret in " + text, () => paragraph.evaluate((element, { text, within }) => {
    const view = element.closest(".pm-paper").visualEditor.view;
    const start = element.textContent.indexOf(text);
    if (start < 0) throw new Error("Missing passage: " + text);
    let offset = start + within;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      if (offset >= 0 && offset < node.length) {
        const position = view.posAtDOM(node, offset);
        const { state } = view;
        const caret = state.selection.constructor.near(state.doc.resolve(position));
        view.dispatch(state.tr.setSelection(caret));
        view.focus();
        // A mark boundary can normalize to either sibling text node.
        const native = getSelection();
        return view.hasFocus() && view.state.selection.empty && view.state.selection.head === position &&
          native.isCollapsed && view.dom.contains(native.focusNode) &&
          view.posAtDOM(native.focusNode, native.focusOffset) === position;
      }
      offset -= node.length;
    }
    throw new Error("Cannot find the insertion site in " + text);
  }, { text, within }), 10000);
}

/** Hold real incoming collaboration traffic while both signed-in authors edit. */
export async function checkWritingSimultaneous(owner, peer, source, format, savedSource) {
  for (const page of [owner, peer]) {
    if (instrumentedPages.has(page)) continue;
    await page.addInitScript(() => {
      if (window.__writingTransportGate) return;
      const NativeWebSocket = window.WebSocket;
      const gate = window.__writingTransportGate = { holding: false, pending: [] };
      window.WebSocket = class extends NativeWebSocket {
        constructor(...args) {
          super(...args);
          this.addEventListener("message", event => {
            if (!gate.holding || typeof event.data !== "string") return;
            let message;
            try { message = JSON.parse(event.data); } catch { return; }
            if (!["doc-update", "doc-update-start", "doc-update-chunk", "doc-update-end"].includes(message.type)) return;
            event.stopImmediatePropagation();
            gate.pending.push({ socket: this, data: event.data, origin: event.origin });
          });
        }
      };
      gate.release = () => {
        gate.holding = false;
        for (const { socket, data, origin } of gate.pending.splice(0)) {
          socket.dispatchEvent(new MessageEvent("message", { data, origin }));
        }
      };
    });
    instrumentedPages.add(page);
  }
  // Install the listener before application socket listeners by creating the
  // real connected Editors again. Authentication stays in each browser context.
  await Promise.all([owner.reload(), peer.reload()]);
  const editor = page => page.locator(format === "quarto" ? ".pm-paper .pmv2-content" : ".pm-paper .compiler-visual[aria-readonly=false]");
  for (const page of [owner, peer]) {
    const mode = page.locator("#reader-source .editor-mode-picker button[data-mode='visual']");
    await mode.waitFor({ state: "visible" });
    if (await mode.getAttribute("aria-pressed") !== "true") await mode.click();
    await editor(page).waitFor({ state: "visible" });
    await until(`${format}: reloaded author has exact baseline`, async () => await readSource(page) === source, 15000);
  }
  const target = "Suppose that $X$ is observed.";
  assert.equal(source.split(target).length - 1, 1, "one independently authored insertion site");
  try {
    for (const page of [owner, peer]) {
      await placeWritingCaret(editor(page), "Suppose that");
    }
    await Promise.all([owner, peer].map(page => page.evaluate(() => { window.__writingTransportGate.holding = true; })));
    await Promise.all([owner.keyboard.insertText("Owner "), peer.keyboard.insertText("Peer ")]);
    // Before delivery, neither author may have observed the other's insertion.
    assert.equal(await readSource(owner), source.replace(target, "Owner " + target));
    assert.equal(await readSource(peer), source.replace(target, "Peer " + target));
    await until(`${format}: both transports actually held incoming messages`, async () =>
      (await owner.evaluate(() => window.__writingTransportGate.pending.length)) > 0 &&
      (await peer.evaluate(() => window.__writingTransportGate.pending.length)) > 0, 15000);
    await Promise.all([owner, peer].map(page => page.evaluate(() => window.__writingTransportGate.release())));
    const alternatives = ["Owner Peer ", "Peer Owner "].map(prefix => source.replace(target, prefix + target));
    await until(`${format}: simultaneous authors converge`, async () => {
      const a = await readSource(owner), b = await readSource(peer);
      return a === b && alternatives.includes(a) && await savedSource() === a;
    }, 15000);
    await editor(owner).focus();
    await owner.keyboard.press("Control+z");
    const peerOnly = source.replace(target, "Peer " + target);
    await until(`${format}: owner undo retains simultaneous peer insertion`, async () =>
      await readSource(owner) === peerOnly && await readSource(peer) === peerOnly && await savedSource() === peerOnly, 15000);
    await editor(peer).focus();
    await peer.keyboard.press("Control+z");
    await until(`${format}: independent undo restores exact source`, async () =>
      await readSource(owner) === source && await readSource(peer) === source && await savedSource() === source, 15000);
    for (const page of [owner, peer]) {
      assert.equal(await page.locator(".pm-app-recovery").count(), 0);
      await editor(page).waitFor({ state: "visible" });
    }
  } finally {
    await Promise.all([owner, peer].map(page => page.evaluate(() => window.__writingTransportGate?.release()).catch(() => {})));
  }
}
