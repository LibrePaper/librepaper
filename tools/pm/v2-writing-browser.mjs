import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const samples = [
  ["latex", "evaluation.tex", "State what you want to evaluate"],
  ["typst", "apa.typ", "citation count ("],
  ["markdown", "book.md", "your first Rust program."],
  ["quarto", "r4ds.qmd", "With ggplot2, you can do more and faster"],
];
const stats = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const rank = fraction => Math.round(sorted[Math.ceil(sorted.length * fraction) - 1] * 100) / 100;
  return { count: values.length, p50: rank(0.5), p95: rank(0.95) };
};

/** Real manuscript bytes, actual Editor/Loro host and sustained ASCII input. */
export async function checkWriting(page, root) {
  const originalUrl = page.url(), results = [];
  const sequence = "We checked the wording carefully and kept the surrounding argument intact. ".repeat(2);
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  await page.evaluate(() => {
    const url = new URL(location.href); url.searchParams.set("visual", "v2"); history.replaceState(null, "", url);
  });
  const removeProbe = () => page.evaluate(() => {
    if (window.v2WritingProbe) window.removeEventListener("keydown", window.v2WritingProbe.listener, true);
    delete window.v2WritingProbe;
  });
  try {
    for (const [format, file, marker] of samples) {
      const source = await readFile(join(root, file), "utf8"), nativeStart = source.indexOf(marker);
      assert(nativeStart >= 0 && nativeStart === source.lastIndexOf(marker), `${file}: unique authored prose target`);
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      const point = await page.evaluate(async marker => {
        await document.fonts.ready;
        const view = document.querySelector(".pm-paper").pmV2.view;
        let position = null;
        view.state.doc.descendants((node, at) => {
          if (position == null && node.isText && node.text.includes(marker)) position = at + node.text.indexOf(marker);
        });
        if (position == null) throw new Error("Manuscript prose target is not editable");
        const { node } = view.domAtPos(position), element = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        element.scrollIntoView({ block: "center" });
        let previous = "", stable = 0;
        for (let frame = 0; frame < 120 && stable < 3; frame++) {
          await new Promise(resolve => requestAnimationFrame(resolve));
          const box = element.getBoundingClientRect(), current = `${box.top}/${box.height}`;
          stable = current === previous ? stable + 1 : 0; previous = current;
        }
        if (stable < 3) throw new Error("Manuscript target did not settle");
        const box = view.coordsAtPos(position);
        return { position, x: box.left, y: (box.top + box.bottom) / 2 };
      }, marker);
      await page.mouse.click(point.x, point.y);
      const at = length => source.slice(0, nativeStart) + sequence.slice(0, length) + source.slice(nativeStart);
      const exact = async length => {
        const actual = await page.evaluate(() => {
          const view = document.querySelector(".pm-paper").pmV2?.view;
          return { source: window.currentText(), v2: Boolean(view), empty: view?.state.selection.empty, caret: view?.state.selection.head };
        });
        assert.deepEqual(actual, { source: at(length), v2: true, empty: true, caret: point.position + length }, `${file}: native text and PM caret after ${length} keys`);
      };
      await exact(0);
      await page.evaluate(() => {
        const probe = { frame: null };
        probe.listener = event => {
          if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
          const start = performance.now();
          probe.frame = new Promise(resolve => requestAnimationFrame(() => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => { channel.port1.close(); channel.port2.close(); resolve(performance.now() - start); };
            channel.port2.postMessage(null);
          }));
        };
        window.v2WritingProbe = probe; window.addEventListener("keydown", probe.listener, true);
      });
      const timings = [];
      try {
        for (const [index, key] of [...sequence].entries()) {
          await page.keyboard.type(key);
          const timing = await page.evaluate(() => window.v2WritingProbe.frame);
          assert.equal(Number.isFinite(timing), true, `${file}: keydown produced a frame observation`);
          timings.push(timing);
          await exact(index + 1);
        }
      } finally { await removeProbe(); }
      const history = async (key, from, to) => {
        let length = from;
        while (length !== to) {
          await page.keyboard.press(`${modifier}+${key}`);
          const next = await page.evaluate(() => window.currentText().length) - source.length;
          assert(Number.isInteger(next) && next >= 0 && next <= sequence.length && (to > from ? next > length : next < length), `${file}: ${key} advances only through this typing history`);
          await exact(next); length = next;
        }
      };
      await history("z", sequence.length, 0);
      await history("Shift+z", 0, sequence.length);
      // Loro restores its hidden CodeMirror undo cursor in the next task.
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
      await exact(sequence.length);
      await page.evaluate(() => window.switchSource(false));
      await page.locator(".cm-content").waitFor({ state: "visible" });
      assert.equal(await page.evaluate(() => window.currentText()), at(sequence.length));
      await page.evaluate(() => window.switchSource(true));
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      await exact(sequence.length);
      // Exercise the undo cursor timer racing a mode switch, without settling first.
      const handoff = await page.evaluate(async () => {
        const component = window.editorComponent(), view = document.querySelector(".pm-paper").pmV2.view;
        const before = component.caret(), mac = /Mac/.test(navigator.platform);
        const initialLength = window.currentText().length; let undoneLength;
        view.focus();
        for (const shiftKey of [false, true]) {
          view.dom.dispatchEvent(new KeyboardEvent("keydown", {
            key: "z", code: "KeyZ", ctrlKey: !mac, metaKey: mac, shiftKey, bubbles: true, cancelable: true,
          }));
          if (!shiftKey) undoneLength = window.currentText().length;
        }
        await window.switchSource(false);
        await new Promise(resolve => setTimeout(resolve, 0));
        return { changed: undoneLength < initialLength, before, after: component.caret(), source: window.currentText() };
      });
      await page.locator(".cm-content").waitFor({ state: "visible" });
      assert.ok(handoff.changed, `${file}: keyboard undo removed text before redo`);
      assert.equal(handoff.source, at(sequence.length), `${file}: same-task undo/redo preserves source`);
      assert.equal(handoff.before, nativeStart + sequence.length);
      assert.equal(handoff.after, handoff.before, `${file}: deferred undo cursor cannot overwrite the Visual-to-Source handoff`);
      await page.evaluate(() => window.switchSource(true));
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      await exact(sequence.length);
      const first = await page.evaluate(() => window.activeFile());
      const second = await page.evaluate(file => window.addTestFile(`writing-reopen.${file.split(".").at(-1)}`, "Reopen control."), file);
      await page.evaluate(({ file, format }) => window.showTestFile(file, format), { file: second, format });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      await page.evaluate(({ file, format }) => window.showTestFile(file, format), { file: first, format });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      await exact(sequence.length);
      assert.equal(await page.locator(".pm-app-recovery").count(), 0, `${file}: ordinary writing creates no recovery draft`);
      results.push({ format, file, characters: source.length, keys: sequence.length, frame: stats(timings), first50: stats(timings.slice(0, 50)), last50: stats(timings.slice(-50)) });
    }
  } finally {
    await removeProbe();
    await page.evaluate(url => history.replaceState(null, "", url), originalUrl);
  }
  console.log(JSON.stringify({ v2Writing: results, method: "Real manuscript input. Captured keydown to RAF plus queued task, including instrumentation overhead. Exact source and PM caret reads occur outside timing. These observations do not isolate paint or native-device latency." }));
}
