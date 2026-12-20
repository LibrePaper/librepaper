import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);
const nativeKeys = (...keys) => execute("xdotool", ["key", "--clearmodifiers", "--delay", "90", ...keys]);
const typeReading = () => execute("xdotool", ["key", "--clearmodifiers", "--delay", "120", "k", "a", "n", "a"]);
const engine = name => execute("ibus", ["engine", name]);
const waitSource = (page, source) => page.waitForFunction(value => window.currentText() === value, source);

/** Opt-in real X11/IBus Anthy input; caller supplies Xvfb, D-Bus and ibus-daemon. */
export async function checkNativeIme(page) {
  assert.equal(process.env.LIBREPAPER_PM_NATIVE_IME, "1");
  const selector = ".pm-paper .pmv2-content";
  const previousEngine = (await execute("ibus", ["engine"])).stdout.trim();
  const source = "Earlier prose.\n\nText here.";
  const expected = "Earlier prose.\n\nText かなhere.";
  const mount = async format => {
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    await page.locator(selector).waitFor({ state: "visible" });
    await waitSource(page, source);
    await page.bringToFront();
    await page.locator(`${selector} p`).filter({ hasText: /^Text here\.$/ }).click();
    assert.equal(await page.evaluate(() => window.caretAt("Text here.", 5)), true);
    await page.evaluate(selector => {
      window.nativeImeEvents = [];
      const editor = document.querySelector(selector);
      for (const type of ["focusout", "keydown", "keyup", "compositionstart", "compositionupdate", "compositionend", "beforeinput", "input"]) {
        editor.addEventListener(type, event => window.nativeImeEvents.push({ type, data: event.key ?? event.data ?? null,
          inputType: event.inputType ?? null, isComposing: event.isComposing ?? null, trusted: event.isTrusted,
          focused: editor.contains(document.activeElement) || editor === document.activeElement,
          source: window.currentText() }));
      }
    }, selector);
  };
  const begin = async (unchangedSource = source) => {
    const eventOffset = await page.evaluate(() => window.nativeImeEvents.length);
    await engine("anthy");
    await page.waitForTimeout(500);
    await typeReading();
    await page.waitForFunction(offset => window.nativeImeEvents.slice(offset).some(event => event.type === "input" && event.isComposing && event.trusted && event.focused && event.data === "かな"), eventOffset);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => window.currentText()), unchangedSource, "native preedit stays local");
    return eventOffset;
  };
  try {
    for (const format of ["latex", "typst", "markdown", "quarto"]) {
      await mount(format);
      await begin();
      await nativeKeys("Return");
      await waitSource(page, expected);
      // XIM on Chromium can mark compositionend untrusted. Assert trusted keyboard-driven preedit and input, then verify the end payload.
      const events = await page.evaluate(() => window.nativeImeEvents);
      assert.equal(events.some(event => event.type === "compositionstart" && event.trusted && event.focused), true, `${format}: native focused composition started`);
      assert(events.some(event => event.type === "input" && event.isComposing && event.trusted && event.data === "かな"), `${format}: trusted kana input`);
      assert.equal(events.some(event => event.type === "compositionend" && event.data === "かな"), true, `${format}: native kana committed`);
      assert.equal(events.filter(event => event.type === "compositionstart").length, 1);
      assert.equal(events.filter(event => event.type === "compositionend").length, 1);
      assert.equal(events.filter(event => event.type === "compositionupdate").every(event => event.source === source), true);
      await engine("xkb:us::eng");
      await nativeKeys("exclam");
      await waitSource(page, expected.replace("かな", "かな!"));
      await nativeKeys("ctrl+z");
      // Host history may group immediate follow-up typing with the committed IME text.
      await page.waitForFunction(({ original, committed }) => [original, committed].includes(window.currentText()), { original: source, committed: expected });
      if (await page.evaluate(() => window.currentText()) === expected) await nativeKeys("ctrl+z");
      await waitSource(page, source);

      // Keep the same Visual pane and let each native commit set the next caret position.
      await mount(format);
      await begin();
      await nativeKeys("Return");
      await waitSource(page, expected);
      await begin(expected);
      await nativeKeys("Return");
      const repeated = expected.replace("かな", "かなかな");
      await waitSource(page, repeated);
      const cancelledOffset = await begin(repeated);
      await nativeKeys("Escape");
      await page.waitForFunction(offset => window.nativeImeEvents.slice(offset).some(event => event.type === "compositionend"), cancelledOffset);
      assert.equal(await page.evaluate(() => window.currentText()), repeated, `${format}: cancelling a later composition preserves both prior commits`);
      await engine("xkb:us::eng");
      await nativeKeys("exclam");
      await waitSource(page, repeated.replace("かなかな", "かなかな!"));

      await mount(format);
      await begin();
      await nativeKeys("Escape");
      await page.waitForFunction(() => window.nativeImeEvents.some(event => event.type === "compositionend"));
      assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: native cancellation preserves exact source`);
      await engine("xkb:us::eng");
      await nativeKeys("exclam");
      await waitSource(page, source.replace("Text ", "Text !"));
      await nativeKeys("ctrl+z");
      await waitSource(page, source);
      // Native preedit must survive an unrelated peer insertion without a DOM rebuild.
      await mount(format);
      await begin();
      await page.evaluate(() => window.remoteInsert("Other ", 0));
      await nativeKeys("Return");
      await waitSource(page, "Other " + expected);
      assert.equal(await page.evaluate(() => window.nativeImeEvents.some(event => event.type === "compositionend" && event.data === "かな")), true, `${format}: native commit after remote insertion`);
      await engine("xkb:us::eng");
      await nativeKeys("ctrl+z");
      await waitSource(page, "Other " + source);
      assert.equal(await page.evaluate(() => window.currentText()), "Other " + source, `${format}: undo keeps insertion received during native preedit`);

      // A peer edit after commit must also remain when undoing only the kana.
      await mount(format);
      await begin();
      await nativeKeys("Return");
      await waitSource(page, expected);
      await page.evaluate(() => window.remoteInsert("Other ", 0));
      await waitSource(page, "Other " + expected);
      await engine("xkb:us::eng");
      await nativeKeys("ctrl+z");
      await waitSource(page, "Other " + source);
      assert.equal(await page.evaluate(() => window.currentText()), "Other " + source, `${format}: direct native undo preserves subsequent remote edit`);

      // Deleting the source owner wins; committed local input remains recoverable.
      await mount(format);
      await begin();
      await page.evaluate(() => window.remoteDelete(16, 26));
      await nativeKeys("Return");
      await waitSource(page, "Earlier prose.\n\n");
      await page.locator(".pm-app-recovery textarea").waitFor();
      assert.equal(await page.locator(".pm-app-recovery textarea").inputValue(), "かな", `${format}: native input whose target was removed remains in recovery`);
      assert.equal(await page.evaluate(() => window.nativeImeEvents.some(event => event.type === "compositionend" && event.data === "かな")), true, `${format}: target deletion completes a real native composition`);
      await engine("xkb:us::eng");
      console.log(`${format}: native X11 IBus Anthy repeated commits, follow-up, undo, cancellation, remote insertion and deletion recovery`);
    }
  } catch (error) {
    console.error((await execute("xdotool",["getwindowfocus","getwindowname"])).stdout);
    console.error(await page.evaluate(() => ({ source: window.currentText(), events: window.nativeImeEvents })));
    throw error;
  } finally {
    if (previousEngine) await engine(previousEngine);
  }
}
