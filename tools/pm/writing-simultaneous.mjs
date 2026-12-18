import assert from "node:assert/strict";
import { until } from "../../web/tests/helpers/deployment.mjs";

const instrumentedPages = new WeakSet();
const readSource = page => page.evaluate(() => {
  const view = document.querySelector(".cm-content")?.cmTile?.root?.view;
  if (!view) return null;
  return view.state.doc.toString();
});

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
  const v2 = new URL(owner.url()).searchParams.get("visual") !== "v1";
  const editor = page => page.locator(v2 ? ".pm-paper .pmv2-content" : ".pm-paper .ProseMirror");
  for (const page of [owner, peer]) {
    const mode = page.getByRole("switch", { name: "Visual mode" });
    await mode.waitFor({ state: "visible" });
    if (await mode.getAttribute("aria-checked") !== "true") await mode.click();
    await editor(page).waitFor({ state: "visible" });
    await until(`${format}: reloaded author has exact baseline`, async () => await readSource(page) === source, 15000);
  }
  const target = "Suppose that $X$ is observed.";
  assert.equal(source.split(target).length - 1, 1, "one independently authored insertion site");
  try {
    for (const page of [owner, peer]) {
      const paragraph = editor(page).locator("p").filter({ hasText: "Suppose that" }).first();
      await paragraph.click({ position: { x: 8, y: 8 } });
      await page.keyboard.press("Home");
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
      assert.equal(await editor(page).isVisible(), true, `${format}: requested visual engine remains active`);
    }
  } finally {
    await Promise.all([owner, peer].map(page => page.evaluate(() => window.__writingTransportGate?.release()).catch(() => {})));
  }
}
