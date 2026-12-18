import assert from "node:assert/strict";
import { checkV2Peers } from "./v2-peers-browser.mjs";

export async function checkV2PeerFuzz(page) {
  const seed = Number(process.env.LIBREPAPER_PM_V2_FUZZ_SEED ?? 168) >>> 0;
  const rounds = Number(process.env.LIBREPAPER_PM_V2_FUZZ_ROUNDS ?? 20);
  if (!Number.isSafeInteger(rounds) || rounds < 1) throw new Error("Expected positive integer rounds");
  console.log(`V2 peer fuzz seed=${seed}, rounds=${rounds}`);
  let state = seed;
  const random = max => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor(state / 0x100000000 * max); };
  await checkV2Peers(page, async ({ format, build, expectSides, expectBoth, focus, delay, reconnect }) => {
    const left = { words: ["target"], at: 0, prefix: "Alpha " }, right = { words: ["target"], at: 0, prefix: "Gamma " };
    const word = h => h.words[h.at];
    const source = (a, b) => build({ alpha: `Alpha ${a}.`, gamma: `Gamma ${b}.` });
    await expectBoth(source(word(left), word(right)), "fuzz initial");
    for (let round = 0; round < rounds; round++) {
      const disconnected = Boolean(random(2)), oldLeft = word(left), oldRight = word(right);
      if (disconnected) await delay();
      for (const h of random(2) ? [left, right] : [right, left]) {
        const side = h === left ? "left" : "right", current = word(h);
        let action = ["insert", "backspace", "undo", "redo"][random(4)];
        if (action === "undo" && h.at === 0) action = "insert";
        if (action === "redo" && h.at === h.words.length - 1) action = "insert";
        await focus(side);
        if (action === "undo" || action === "redo") {
          await page.keyboard.press(action === "undo" ? "Control+z" : "Control+Shift+z");
          h.at += action === "undo" ? -1 : 1;
        } else {
          const offset = random(current.length + 1);
          const back = action === "backspace" && offset > 0;
          const insert = String.fromCharCode(97 + random(26));
          const next = back ? current.slice(0, offset - 1) + current.slice(offset) : current.slice(0, offset) + insert + current.slice(offset);
          await select(page, side, h.prefix + current + ".", h.prefix.length + offset - Number(back), Number(back));
          if (back) await page.keyboard.press("Backspace");
          else await paste(page, side, insert);
          h.words.splice(h.at + 1); h.words.push(next); h.at++;
        }
        await expectSides(source(word(left), disconnected ? oldRight : word(right)),
          source(disconnected ? oldLeft : word(left), word(right)), `seed ${seed} round ${round} ${side} ${action}`);
      }
      if (disconnected) await reconnect();
      await expectBoth(source(word(left), word(right)), `seed ${seed} round ${round} reconnect`);
    }
  }, { includeOrg: true });
  await checkV2Peers(page, helpers => checkOverlap(page, helpers, random, rounds), { includeOrg: true });
  await checkV2Peers(page, helpers => checkDeleteInsert(page, helpers, random, rounds), { includeOrg: true });
  console.log(`V2 peer fuzz seed=${seed}, ${rounds} rounds per phase and format`);
}

async function paste(page, side, text) {
  await page.evaluate(({ side, text }) => {
    const root = document.querySelector(`[data-peer="${side}"] .pm-paper`).pmV2.view.dom;
    const transfer = new DataTransfer();
    transfer.setData("text/plain", text);
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer });
    // Firefox may discard the transfer passed to the synthetic event constructor.
    if (event.clipboardData !== transfer) Object.defineProperty(event, "clipboardData", { value: transfer });
    root.dispatchEvent(event);
    if (!event.defaultPrevented) throw new Error("The peer editor did not handle paste");
  }, { side, text });
}

async function select(page, side, alpha, offset, length = 0) {
  const pos = await page.evaluate(({ side, alpha, offset, length }) => {
    const view = document.querySelector(`[data-peer="${side}"] .pm-paper`).pmV2.view;
    let found = null;
    view.state.doc.descendants((node, at) => {
      if (found == null && node.isText && node.text.includes(alpha)) found = at + node.text.indexOf(alpha) + offset;
    });
    if (found != null) {
      const Selection = view.state.selection.constructor;
      view.dispatch(view.state.tr.setSelection(Selection.create(view.state.doc, found, found + length)));
    }
    return found;
  }, { side, alpha, offset, length });
  assert.notEqual(pos, null, `${side}: missing ${alpha}`);
}

/** Concurrent same-position insertions with independent author history. */
async function checkOverlap(page, { format, build, expectSides, expectBoth, focus, delay, reconnect }, random, rounds) {
  let alpha = "Alpha target.";
  for (let round = 0; round < rounds; round++) {
    const at = 1 + random(alpha.length - 2);
    const leftChar = String.fromCharCode(65 + random(13));
    const rightChar = String.fromCharCode(78 + random(13));
    const leftAlpha = alpha.slice(0, at) + leftChar + alpha.slice(at);
    const rightAlpha = alpha.slice(0, at) + rightChar + alpha.slice(at);
    const step = `${format} overlapping insertions round ${round + 1}`;
    await delay();
    await focus("left"); await select(page, "left", alpha, at); await page.keyboard.type(leftChar);
    await focus("right"); await select(page, "right", alpha, at); await page.keyboard.type(rightChar);
    await expectSides(build({ alpha: leftAlpha }), build({ alpha: rightAlpha }), `${step}: buffered edits`);
    await reconnect();
    const merged = await page.evaluate(() => window.peerText("left"));
    const insert = letters => alpha.slice(0, at) + letters + alpha.slice(at);
    assert.ok([build({ alpha: insert(leftChar + rightChar) }), build({ alpha: insert(rightChar + leftChar) })].includes(merged), `${step}: only either insertion ordering is valid`);
    const mergedAlpha = merged === build({ alpha: insert(leftChar + rightChar) }) ? insert(leftChar + rightChar) : insert(rightChar + leftChar);
    await expectBoth(build({ alpha: mergedAlpha }), `${step}: merged`);
    const order = random(2) === 0 ? ["left", "right"] : ["right", "left"];
    const firstSurvivor = order[0] === "left" ? rightAlpha : leftAlpha;
    for (const [index, side] of order.entries()) {
      await focus(side); await page.keyboard.press("Control+z");
      await expectBoth(build({ alpha: index === 0 ? firstSurvivor : alpha }), `${step}: ${side} undo`);
    }
    for (const [index, side] of [...order].reverse().entries()) {
      await focus(side); await page.keyboard.press("Control+Shift+z");
      await expectBoth(build({ alpha: index === 0 ? firstSurvivor : mergedAlpha }), `${step}: ${side} redo`);
    }
    alpha = mergedAlpha;
  }
}

/** Concurrent deletion and insertion at an edge of the deleted character. */
async function checkDeleteInsert(page, { format, build, expectSides, expectBoth, focus, delay, reconnect }, random, rounds) {
  let alpha = "Alpha target.";
  for (let round = 0; round < rounds; round++) {
    const at = "Alpha ".length + random("target".length);
    const removed = alpha[at];
    const insert = String.fromCharCode(97 + (removed.charCodeAt(0) - 97 + 1 + random(25)) % 26);
    const edge = at + random(2);
    const deletion = alpha.slice(0, at) + alpha.slice(at + 1);
    const insertion = alpha.slice(0, edge) + insert + alpha.slice(edge);
    const replace = text => alpha.slice(0, at) + text + alpha.slice(at + 1);
    const source = text => build({ alpha: text });
    const mergedAlpha = replace(insert);
    const step = `${format} concurrent delete and insert round ${round + 1}`;
    await delay();
    await focus("left");
    await select(page, "left", alpha, at, 1);
    await page.keyboard.press("Backspace");
    await focus("right");
    await select(page, "right", alpha, edge);
    await paste(page, "right", insert);
    await expectSides(source(deletion), source(insertion), `${step}: buffered edits`);
    await reconnect();
    await expectBoth(source(mergedAlpha), `${step}: merged`);

    await focus("left");
    await page.keyboard.press("Control+z");
    // Either order preserves both characters when the deleted character is restored
    // at the same boundary as the concurrent insertion.
    const restored = await page.evaluate(() => window.peerText("left"));
    assert.ok([source(replace(removed + insert)), source(replace(insert + removed))].includes(restored),
      `${step}: undo deletion must restore the deleted character and preserve the insertion`);
    await expectBoth(restored, `${step}: undo deletion`);
    await focus("right");
    await page.keyboard.press("Control+z");
    await expectBoth(source(alpha), `${step}: undo insertion`);

    await focus("left");
    await page.keyboard.press("Control+Shift+z");
    await expectBoth(source(deletion), `${step}: redo deletion`);
    await focus("right");
    await page.keyboard.press("Control+Shift+z");
    await expectBoth(source(mergedAlpha), `${step}: redo insertion`);
    alpha = mergedAlpha;
  }
}
