import assert from "node:assert/strict";

const HIDDEN = "hidden note";
const formats = {
  latex: { ext: "tex", comment: `% ${HIDDEN}`, inline: String.raw`\unknown{kept}`, bold: String.raw`\textbf{target}`,
    block: "\\begin{verbatim}\nkept block\n\\end{verbatim}", open: "\\documentclass{article}\n\\begin{document}\n", close: "\n\\end{document}",
    preamble: ["Preamble"] },
  typst: { ext: "typ", comment: `// ${HIDDEN}`, inline: "#unknown(kept)", bold: "*target*", block: "```text\nkept block\n```" },
  markdown: { ext: "md", comment: `<!-- ${HIDDEN} -->`, inline: "`kept`", bold: "**target**", block: "```text\nkept block\n```" },
  quarto: { ext: "qmd", comment: `<!-- ${HIDDEN} -->`, inline: "`kept`", bold: "**target**", block: "```text\nkept block\n```" },
};
const org = {
  ext: "org", comment: `# ${HIDDEN}`, commentLabel: "Preamble", inline: "=kept=", bold: "*target*",
  block: "#+begin_src text\nkept block\n#+end_src", blockLabel: "kept block",
};

/** Two V2 app Editors on two real Loro sessions: convergence, carets and per-author undo. */
export async function checkV2Peers(page, scenario, { includeOrg = false } = {}) {
  const originalUrl = await page.evaluate(() => location.href);
  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.set("visual", "v2");
    history.replaceState(null, "", url);
    window.readV2Peer = side => {
      const pane = document.querySelector(`[data-peer="${side}"] .pm-paper`);
      const root = pane?.querySelector(".pmv2-content");
      if (!root || !pane.pmV2) return { source: window.peerText(side), v2: false };
      return {
        source: window.peerText(side), v2: true, editorSource: pane.pmV2.getSnapshot().source,
        paragraphs: [...root.querySelectorAll("p")].map(node => {
          const copy = node.cloneNode(true);
          for (const object of copy.querySelectorAll(".pmv2-opaque")) object.replaceWith("\ufffc");
          return copy.textContent;
        }),
        objects: [...root.querySelectorAll(".pmv2-opaque")].map(node => node.textContent.trim()),
        strong: [...root.querySelectorAll("strong")].map(node => node.textContent),
        commentVisible: root.textContent.includes("hidden note"),
        trackedChanges: window.peerChanges(side).length,
      };
    };
  });
  try {
    for (const format of Object.keys(formats)) await checkFormat(page, format, formats[format], scenario);
    if (includeOrg) await checkFormat(page, "org", org, scenario);
  } finally {
    await page.evaluate(url => {
      delete window.readV2Peer;
      history.replaceState(null, "", url);
    }, originalUrl);
  }
}

async function checkFormat(page, format, native, scenario) {
  const displayed = raw => raw.startsWith("`") || format === "org" ? raw.slice(1, -1) : raw;
  const open = native.open ?? "", close = native.close ?? "";
  const build = ({ alpha = "Alpha target.", beta = "Beta", gamma = "Gamma target." } = {}) =>
    open + [alpha, native.comment, `${beta} ${native.inline} stays.`, gamma, native.block].join("\n\n") + close;

  const bold = word => native.bold.replace("target", word);
  /** What one V2 pane must show for an exact native source. */
  const shown = source => {
    const marked = ["target", "tarXget", "漢字"].filter(word => source.includes(bold(word)));
    const inline = ["AkeptB", "Akept", "keptB", "kept"].map(word => native.inline.replace("kept", word)).find(value => source.includes(value));
    return { source, v2: true, editorSource: source,
    paragraphs: source.slice(open.length, source.length - close.length).split("\n\n")
      .filter(part => part !== native.comment && part !== native.block)
      .map(part => marked.reduce((text, word) => text.replace(bold(word), word), part.replace(inline, "\ufffc"))),
    objects: [...(native.preamble ?? []), ...(native.commentLabel ? [native.commentLabel] : []),
      displayed(inline), native.blockLabel ?? native.block],
    strong: marked,
    commentVisible: false, trackedChanges: 0 };
  };
  const expectSides = async (left, right, step) => {
    const expected = { left: shown(left), right: shown(right) };
    try {
      await page.waitForFunction(value => JSON.stringify({ left: window.readV2Peer("left"), right: window.readV2Peer("right") }) === value,
        JSON.stringify(expected));
    } catch (error) {
      const actual = await page.evaluate(() => ({ left: window.readV2Peer("left"), right: window.readV2Peer("right") }));
      assert.deepEqual(actual, expected, `${format}: ${step}`);
      throw error;
    }
  };
  const expectBoth = (source, step) => expectSides(source, source, step);

  const focus = async side => {
    assert.equal(await page.evaluate(side => {
      const view = document.querySelector(`[data-peer="${side}"] .pm-paper`).pmV2.view;
      view.focus();
      return view.hasFocus();
    }, side), true, `${format}: ${side} takes focus`);
  };
  const caret = async (side, text, offset) => {
    const point = await page.evaluate(({ side, text, offset }) => {
      const view = document.querySelector(`[data-peer="${side}"] .pm-paper`)?.pmV2?.view;
      let position = null;
      view?.state.doc.descendants((node, at) => {
        if (position == null && node.isText && node.text.includes(text)) position = at + node.text.indexOf(text) + offset;
      });
      if (position == null) return null;
      const { node } = view.domAtPos(position);
      (node.nodeType === Node.TEXT_NODE ? node.parentElement : node).scrollIntoView({ block: "center", inline: "nearest" });
      const bounds = view.coordsAtPos(position);
      return { position, x: bounds.left, y: (bounds.top + bounds.bottom) / 2 };
    }, { side, text, offset });
    assert.ok(point, `${format}: ${side} shows ${JSON.stringify(text)}`);
    await page.mouse.click(point.x, point.y);
    await page.waitForFunction(({ side, position }) => {
      const { view } = document.querySelector(`[data-peer="${side}"] .pm-paper`).pmV2;
      return view.hasFocus() && view.state.selection.empty && view.state.selection.from === position;
    }, { side, position: point.position });
  };
  const toggleBold = async side => {
    await caret(side, "target", 0);
    for (let index = 0; index < "target".length; index++) await page.keyboard.press("Shift+ArrowRight");
    await page.waitForFunction(side => {
      const { state } = document.querySelector(`[data-peer="${side}"] .pm-paper`).pmV2.view;
      return state.doc.textBetween(state.selection.from, state.selection.to) === "target";
    }, side);
    await page.keyboard.press("Control+b");
  };
  const delay = () => page.evaluate(() => window.peerDelayUpdates());
  const reconnect = async () => assert.deepEqual(
    await page.evaluate(() => [...new Set(window.peerReconnect())].sort()), ["left", "right"], `${format}: both sides had buffered updates`);

  /**
   * Walk one author's history through `states` (current source first). A typing
   * burst can be one undo item or several: a remote update always closes it,
   * and so does Loro's one second merge interval on a slow machine. Each press
   * must therefore advance to some later state, and never reach any other text.
   * With only two states, exactly one press is made.
   */
  const walk = async (side, key, states, step) => {
    await focus(side);
    for (let at = 0; at < states.length - 1;) {
      await page.keyboard.press(key);
      const allowed = states.slice(at + 1);
      try {
        await page.waitForFunction(allowed => {
          const source = window.peerText("left");
          return source === window.peerText("right") && allowed.includes(source);
        }, allowed);
      } catch (error) {
        const actual = await page.evaluate(() => ({ left: window.peerText("left"), right: window.peerText("right") }));
        throw new Error(`${format}: ${step}: ${JSON.stringify(actual)} is not one of ${JSON.stringify(allowed)}`, { cause: error });
      }
      const source = await page.evaluate(() => window.peerText("left"));
      at = states.indexOf(source);
      assert.ok(at > 0, `${format}: ${step}: source stays in this author's history`);
      await expectBoth(source, step);
    }
  };
  const undo = (side, states, step) => walk(side, "Control+z", states, `${side} undoes ${step}`);
  const redo = (side, states, step) => walk(side, "Control+Shift+z", [...states].reverse(), `${side} redoes ${step}`);

  const withPeers = async (scenario, source = build()) => {
    try {
      await page.evaluate(spec => window.mountPeerPapers(spec), { format, ext: native.ext, source, untracked: true, annotating: false });
      await page.waitForFunction(() => ["left", "right"].every(side => {
        const pane = document.querySelector(`[data-peer="${side}"] .pm-paper`);
        return pane?.pmV2 || pane?.pmEditor;
      }));
      for (const side of ["left", "right"]) {
        assert.equal(await page.evaluate(side => Boolean(document.querySelector(`[data-peer="${side}"] .pm-paper`).pmV2), side), true,
          `${format}: ${side} fell back to V1`);
        await page.locator(`[data-peer="${side}"] .pmv2-content`).waitFor({ state: "visible" });
      }
      await expectBoth(source, "initial document");
      await scenario();
    } finally {
      await page.evaluate(() => window.disposePeerPapers());
    }
  };

  if (scenario) return withPeers(() => scenario({ format, build, expectSides, expectBoth, focus, delay, reconnect }));

  // Keep native tentative IME text local while another real Loro session edits.
  await withPeers(async () => {
    const chromium = page.context().browser()?.browserType().name() === "chromium";
    const cdp = chromium ? await page.context().newCDPSession(page) : null;
    let preeditLength = null;
    const compose = async (text, finish = false) => {
      if (cdp) {
        await cdp.send(finish ? "Input.insertText" : "Input.imeSetComposition",
          finish ? { text } : { text, selectionStart: text.length, selectionEnd: text.length });
        return;
      }
      await page.evaluate(({ text, finish, previous }) => {
        const view = document.querySelector('[data-peer="left"] .pm-paper').pmV2.view, root = view.dom;
        const to = view.state.selection.head, from = to - (previous ?? 0);
        if (previous == null) root.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
        if (!finish && text) root.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: text }));
        view.dispatch(view.state.tr.insertText(text, from, to));
        if (finish || !text) root.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: text }));
      }, { text, finish, previous: preeditLength });
      preeditLength = finish || !text ? null : text.length;
    };
    if (!chromium) console.log(`${format}: synthetic peer composition events/PM preedit transactions (not native IME)`);
    const base = build(), remote = build({ alpha: "AlphaR target." });
    const committed = build({ alpha: "AlphaR target.", gamma: "Gamma漢字 target." });
    const nativeBoth = async expected => {
      await page.waitForFunction(expected => ["left", "right"].every(side => window.peerText(side) === expected), expected);
      assert.deepEqual(await page.evaluate(() => [window.peerText("left"), window.peerText("right")]), [expected, expected]);
    };
    try {
      await caret("left", "Gamma", 5);
      await compose("かな");
      await page.waitForFunction(() => document.querySelector('[data-peer="left"] .pmv2-content').textContent.includes("Gammaかな"));
      await nativeBoth(base);
      assert.equal(await page.locator('[data-peer="right"] .pmv2-content').textContent().then(text => text.includes("かな")), false, "tentative IME is not sent to the peer");
      // Dispatch through the peer's real CodeMirror/Loro host without stealing
      // OS focus, which would itself finish the owner's native composition.
      await page.evaluate(at => {
        const view = document.querySelector('[data-peer="right"] .cm-content').cmTile.root.view;
        view.dispatch({ changes: { from: at, insert: "R" } });
      }, base.indexOf("Alpha") + 5);
      await nativeBoth(remote);
      assert.equal(await page.evaluate(() => document.querySelector('[data-peer="left"] .pm-paper').pmV2.view.hasFocus()), true);
      await compose("漢字", true);
      await expectBoth(committed, "committed IME rebases across earlier remote insertion");
      assert.deepEqual(await page.evaluate(() => {
        const { selection } = document.querySelector('[data-peer="left"] .pm-paper').pmV2.view.state;
        return { empty: selection.empty, offset: selection.$head.parentOffset };
      }), { empty: true, offset: "Gamma漢字".length }, "committed IME caret stays after Japanese text despite earlier remote insertion");
      await undo("left", [committed, remote], "only committed Japanese text, retaining remote edit");
      await caret("left", "Gamma", 5);
      await compose("かん");
      await page.waitForFunction(() => document.querySelector('[data-peer="left"] .pmv2-content').textContent.includes("Gammaかん"));
      await nativeBoth(remote);
      await compose("");
      await expectBoth(remote, "cancelled composition writes nothing");
      await focus("left");
      await page.keyboard.press("Control+z");
      await expectBoth(remote, "cancelled composition adds no undo entry");
      if (chromium) {
        await caret("left", "Gamma", 5);
        await page.keyboard.type(" ");
        const pending = build({ alpha: "AlphaR target.", gamma: "Gamma  target." });
        await expectBoth(pending, "space provides unambiguous pending style boundary");
        await page.keyboard.press("Control+b");
        const button = page.locator('[data-peer="left"] .pm-app-toolbar').getByRole("button", { name: "Bold", exact: true });
        assert.equal(await button.getAttribute("aria-pressed"), "true");
        await compose("かな");
        await page.waitForFunction(() => document.querySelector('[data-peer="left"] .pmv2-content').textContent.includes("Gamma かな"));
        await nativeBoth(pending);
        await page.evaluate(at => {
          document.querySelector('[data-peer="right"] .cm-content').cmTile.root.view.dispatch({ changes: { from: at, insert: "S" } });
        }, pending.indexOf("Beta") + 4);
        const pendingRemote = build({ alpha: "AlphaR target.", beta: "BetaS", gamma: "Gamma  target." });
        await nativeBoth(pendingRemote);
        assert.equal(await button.getAttribute("aria-pressed"), "true", "pending Bold survives peer edit during IME");
        await compose("漢字", true);
        const styled = build({ alpha: "AlphaR target.", beta: "BetaS", gamma: `Gamma ${bold("漢字")} target.` });
        await expectBoth(styled, "Japanese commit retains pending Bold across peer update");
        assert.equal(await button.getAttribute("aria-pressed"), "true");
        await undo("left", [styled, pendingRemote], "styled IME commit preserves unrelated peer typing");
      }
    } finally { await cdp?.detach(); }
  });

  // Pending formatting belongs to the caret, even while another author edits.
  const pendingSource = (r = "", s = "", word = "", tail = "") => build({
    alpha: `Alpha${r} plain.`, beta: `Beta${s}`, gamma: `Gamma ${word}${tail} tail.`,
  });
  await withPeers(async () => {
    const boldButton = page.locator('[data-peer="left"] .pm-app-toolbar').getByRole("button", { name: "Bold", exact: true });
    await caret("left", "Gamma  tail.", 6);
    await page.keyboard.press("Control+b");
    assert.equal(await boldButton.getAttribute("aria-pressed"), "true");
    await expectBoth(pendingSource(), "pending Bold writes no source");
    await caret("right", "Alpha", 5);
    await page.keyboard.type("R");
    await expectBoth(pendingSource("R"), "remote earlier edit preserves pending caret");
    assert.equal(await boldButton.getAttribute("aria-pressed"), "true", "remote edit preserves pending Bold");
    await focus("left");
    await page.keyboard.insertText("target");
    const styled = bold("target");
    await expectBoth(pendingSource("R", "", styled), "pending Bold formats the unique target");
    await page.keyboard.press("Control+b");
    assert.equal(await boldButton.getAttribute("aria-pressed"), "false");
    await caret("right", "Beta", 4);
    await page.keyboard.type("S");
    await expectBoth(pendingSource("R", "S", styled), "second unrelated remote edit");
    assert.equal(await boldButton.getAttribute("aria-pressed"), "false", "remote edit preserves explicit plain mode");
    await focus("left");
    await page.keyboard.type(".");
    await expectBoth(pendingSource("R", "S", styled, "."), "following punctuation stays outside Bold");
    const left = [pendingSource("R", "S", styled, "."), pendingSource("R", "S", styled), pendingSource("R", "S")];
    await undo("left", left, "styled insertion and plain punctuation beside remote edits");
    await redo("left", left, "styled insertion and plain punctuation beside remote edits");
    const right = [pendingSource("R", "S", styled, "."), pendingSource("R", "", styled, "."), pendingSource("", "", styled, ".")];
    await undo("right", right, "remote edits preserve the other author's styled prose");
    await redo("right", right, "remote edits preserve the other author's styled prose");
  }, pendingSource());

  // Separate source-dialog insertions merge within one protected native owner.
  await withPeers(async () => {
    const at = word => build().replace(native.inline, native.inline.replace("kept", word));
    const changeObject = async (side, word) => {
      await page.locator(`[data-peer="${side}"] .pmv2-opaque:not(pre)`).filter({ hasText: displayed(native.inline) }).click();
      const dialog = page.locator(".pmv2-source-overlay[open]"), input = dialog.locator("textarea");
      await dialog.waitFor({ state: "visible" });
      assert.equal(await input.inputValue(), native.inline, `${format}: ${side} opens the original exact object`);
      await input.fill(native.inline.replace("kept", word));
      await dialog.locator('[data-pmv2-object="apply"]').click();
      await dialog.waitFor({ state: "hidden" });
    };
    await delay();
    await changeObject("left", "Akept");
    await changeObject("right", "keptB");
    await expectSides(at("Akept"), at("keptB"), "disconnected source dialogs each retain one exact protected object");
    await reconnect();
    await expectBoth(at("AkeptB"), "source-dialog insertions converge inside the same protected object");
    for (const side of ["left", "right"]) assert.equal(await page.locator(`[data-peer="${side}"] .pmv2-opaque`).allTextContents()
      .then(values => values.filter(value => value.trim() === displayed(native.inline.replace("kept", "AkeptB"))).length), 1);
    await undo("left", [at("AkeptB"), at("keptB")], "its source prefix while retaining the peer suffix");
    await undo("right", [at("keptB"), at("kept")], "its source suffix");
    await redo("left", [at("Akept"), at("kept")], "its source prefix alone");
    await redo("right", [at("AkeptB"), at("Akept")], "its source suffix beside restored prefix");
  });

  // Connected editing, then each author's own history.
  await withPeers(async () => {
    const at = (l, m, r, s) => build({ alpha: `Alpha${l} target.${s}`, beta: `Beta${m}`, gamma: `Gamma${r} target.` });
    await caret("right", "Gamma", 5);
    await page.keyboard.type("R");
    await expectBoth(at("", "", "R", ""), "right types in the last paragraph");
    // Left has no history yet. Its undo must not take back the right author's
    // edit. The next exact source proves that nothing arrived late either.
    await focus("left");
    await page.keyboard.press("Control+z");
    await caret("left", "Alpha", 5);
    await page.keyboard.type("L");
    await expectBoth(at("L", "", "R", ""), "left types in the first paragraph after an empty undo");
    await caret("right", "target.", 7);
    await page.keyboard.type("S");
    await expectBoth(at("L", "", "R", "S"), "right types in the paragraph left edited");
    await caret("left", "Beta", 4);
    await page.keyboard.type("M");
    await expectBoth(at("L", "M", "R", "S"), "left types before an inline object");

    const left = [at("L", "M", "R", "S"), at("L", "", "R", "S"), at("", "", "R", "S")];
    await undo("left", left, "live edits");
    const right = [at("", "", "R", "S"), at("", "", "R", ""), at("", "", "", "")];
    await undo("right", right, "live edits");
    await redo("right", right, "live edits");
    await redo("left", left, "live edits");
  });

  // Concurrent bursts at the same position. Either order is valid.
  await withPeers(async () => {
    const at = text => build({ alpha: `Alpha${text} target.` });
    await delay();
    await caret("left", "Alpha", 5);
    await page.keyboard.type("LM");
    await expectSides(at("LM"), at(""), "left types while disconnected");
    await caret("right", "Alpha", 5);
    await page.keyboard.type("RS");
    await expectSides(at("LM"), at("RS"), "right types at the same position while disconnected");
    await reconnect();
    const orders = [at("LMRS"), at("RSLM")];
    await page.waitForFunction(() => window.peerText("left") === window.peerText("right"));
    const converged = await page.evaluate(() => window.peerText("left"));
    assert.ok(orders.includes(converged), `${format}: each insertion survives once: ${converged}`);
    await expectBoth(converged, "same position converges");
    const pair = (left, right) => at(converged === orders[0] ? left + right : right + left);
    const left = ["LM", "L", ""].map(text => pair(text, "RS"));
    await undo("left", left, "the same position burst");
    await redo("left", left, "the same position burst");
    const right = ["RS", "R", ""].map(text => pair("LM", text));
    await undo("right", right, "the same position burst");
    await redo("right", right, "the same position burst");
  });

  // Several concurrent edits at different positions, some in one paragraph.
  await withPeers(async () => {
    const at = (lm, n, rs, t) => build({ alpha: `Alpha${lm} target.${t}`, beta: `Beta${rs}`, gamma: `Gamma${n} target.` });
    await delay();
    await caret("left", "Alpha", 5);
    await page.keyboard.type("LM");
    await caret("left", "Gamma", 5);
    await page.keyboard.type("N");
    await caret("right", "Beta", 4);
    await page.keyboard.type("RS");
    await caret("right", "target.", 7);
    await page.keyboard.type("T");
    await expectSides(at("LM", "N", "", ""), at("", "", "RS", "T"), "both sides type while disconnected");
    await reconnect();
    await expectBoth(at("LM", "N", "RS", "T"), "different positions converge");
    const left = [["LM", "N"], ["LM", ""], ["L", ""], ["", ""]].map(([lm, n]) => at(lm, n, "RS", "T"));
    await undo("left", left, "different positions");
    await redo("left", left, "different positions");
    const right = [["RS", "T"], ["RS", ""], ["R", ""], ["", ""]].map(([rs, t]) => at("LM", "N", rs, t));
    await undo("right", right, "different positions");
    await redo("right", right, "different positions");
  });

  // A caret follows its text when a remote insertion lands before it. No caret
  // is placed again after a remote update; only keyboard focus moves.
  await withPeers(async () => {
    const at = (r, x, w) => build({ alpha: `Alpha${r} target${x}.`, gamma: `Gamma${w} target.` });
    await delay();
    await caret("right", "Alpha", 5);
    await page.keyboard.type("R");
    await caret("left", "target", 6);
    await page.keyboard.type("X");
    await expectSides(at("", "X", ""), at("R", "", ""), "one paragraph edited on both sides while disconnected");
    await reconnect();
    await expectBoth(at("R", "X", ""), "remote insertion before the focused caret");
    await page.keyboard.type("Y");
    await expectBoth(at("R", "XY", ""), "left continues at its caret");
    await focus("right");
    await page.keyboard.type("S");
    await expectBoth(at("RS", "XY", ""), "right continues before a remote insertion");
    await focus("left");
    await page.keyboard.type("Z");
    await expectBoth(at("RS", "XYZ", ""), "left continues after losing and regaining focus");
    await caret("left", "Gamma", 5);
    await focus("right");
    await page.keyboard.type("T");
    await expectBoth(at("RST", "XYZ", ""), "remote insertion in an earlier paragraph");
    await focus("left");
    await page.keyboard.type("W");
    await expectBoth(at("RST", "XYZ", "W"), "left continues in the later paragraph");
    const left = [["XYZ", "W"], ["XYZ", ""], ["XY", ""], ["X", ""], ["", ""]].map(([x, w]) => at("RST", x, w));
    await undo("left", left, "a burst split by remote updates");
    await redo("left", left, "a burst split by remote updates");
    const right = ["RST", "RS", "R", ""].map(r => at(r, "XYZ", "W"));
    await undo("right", right, "a burst split by remote updates");
    await redo("right", right, "a burst split by remote updates");
  });

  // Sustained author-local histories survive repeated delivery pauses.
  await withPeers(async () => {
    const leftLetters = "abcdefgh", rightLetters = "ABCDEFGH";
    const at = (left, right) => build({ alpha: `Alpha${left} target.`, gamma: `Gamma${right} target.` });
    let left = "", right = "";
    for (let round = 0; round < leftLetters.length; round++) {
      const buffered = round === 2 || round === 5, previousLeft = left, previousRight = right;
      if (buffered) await delay();
      await caret("left", "Alpha", 5 + left.length);
      await page.keyboard.type(leftLetters[round]);
      left += leftLetters[round];
      if (!buffered) await expectBoth(at(left, right), `sustained round ${round + 1}: left insertion`);
      await caret("right", "Gamma", 5 + right.length);
      await page.keyboard.type(rightLetters[round]);
      right += rightLetters[round];
      if (buffered) {
        await expectSides(at(left, previousRight), at(previousLeft, right), `sustained round ${round + 1}: independent buffered edits`);
        await reconnect();
      }
      await expectBoth(at(left, right), `sustained round ${round + 1}: exact native, visible panes and hidden bytes`);
    }
    const prefixes = text => Array.from({ length: text.length + 1 }, (_, index) => text.slice(0, text.length - index));
    await undo("left", prefixes(left).map(value => at(value, right)), "all sustained left edits while preserving right edits");
    await undo("right", prefixes(right).map(value => at("", value)), "all sustained right edits");
    await redo("left", prefixes(left).map(value => at(value, "")), "only sustained left edits");
    await redo("right", prefixes(right).map(value => at(left, value)), "only sustained right edits");
    await expectBoth(at(left, right), "sustained session restored independently by both authors");
  });

  // Multiline paste and its next key stay separate from a disconnected peer's edits.
  const originalAlpha = "Alpha first.\n\nSecond target.";
  await withPeers(async () => {
    const pastedAlpha = "Alpha two paragraphs.\n\nsecond paste target.", typedAlpha = pastedAlpha.replace("paste target", "paste Xtarget");
    const remoteGamma = "GammaR target.", at = (alpha, gamma = remoteGamma) => build({ alpha, gamma });
    await delay();
    await caret("left", "Alpha", 0);
    assert.equal(await page.evaluate(() => {
      const view = document.querySelector('[data-peer="left"] .pm-paper').pmV2.view;
      let from = null, to = null;
      view.state.doc.descendants((node, pos) => {
        if (node.isText && node.text.includes("Alpha first.")) from = pos + node.text.indexOf("first.");
        if (node.isText && node.text.includes("Second target.")) to = pos + node.text.indexOf("target.");
      });
      if (from == null || to == null) return false;
      view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.create(view.state.doc, from, to)));
      return view.state.doc.textBetween(from, to, "\n\n") === "first.\n\nSecond ";
    }), true, `${format}: paste selection crosses exactly the plain paragraphs`);
    assert.equal(await page.evaluate(() => {
      const data = new DataTransfer(); data.setData("text/plain", "two paragraphs.\n\nsecond paste ");
      const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
      if (event.clipboardData !== data) Object.defineProperty(event, "clipboardData", { value: data });
      document.querySelector('[data-peer="left"] .pmv2-content').dispatchEvent(event);
      return event.defaultPrevented;
    }), true, `${format}: synthetic paste reaches and is handled by ProseMirror`);
    await expectSides(at(pastedAlpha, "Gamma target."), at(originalAlpha, "Gamma target."), "paste accepted before the next key");
    assert.deepEqual(await page.evaluate(() => {
      const view = document.querySelector('[data-peer="left"] .pm-paper').pmV2.view;
      let expected = null;
      view.state.doc.descendants((node, pos) => {
        if (node.isText && node.text.includes("second paste target.")) expected = pos + node.text.indexOf("second paste target.") + "second paste ".length;
      });
      const dom = getSelection();
      return { found: expected != null, collapsed: view.state.selection.empty, caret: view.state.selection.head === expected,
        native: Boolean(dom?.isCollapsed && dom.anchorNode && view.dom.contains(dom.anchorNode) && view.posAtDOM(dom.anchorNode, dom.anchorOffset) === expected) };
    }), { found: true, collapsed: true, caret: true, native: true }, `${format}: paste leaves the native and PM caret before the preserved suffix`);
    await page.keyboard.type("X");
    await caret("right", "Gamma", 5);
    await page.keyboard.type("R");
    await expectSides(at(typedAlpha, "Gamma target."), at(originalAlpha), "paste, next key and peer edit while disconnected");
    await reconnect();
    await expectBoth(at(typedAlpha), "multiline paste converges with peer typing");
    await undo("left", [at(typedAlpha), at(pastedAlpha)], "only the letter after multiline paste");
    await undo("left", [at(pastedAlpha), at(originalAlpha)], "the paste while retaining the peer's Gamma edit");
    await redo("left", [at(pastedAlpha), at(originalAlpha)], "the multiline paste");
    await redo("left", [at(typedAlpha), at(pastedAlpha)], "the following letter");
    await undo("right", [at(typedAlpha), at(typedAlpha, "Gamma target.")], "Gamma typing while retaining pasted paragraphs");
    await redo("right", [at(typedAlpha), at(typedAlpha, "Gamma target.")], "Gamma typing beside restored paste");
  }, build({ alpha: originalAlpha }));

  // A paragraph split is one isolated undo item beside concurrent typing.
  await withPeers(async () => {
    const at = (alpha, r) => build({ alpha, beta: `Beta${r}` });
    const whole = "Alpha target.", split = "Al\n\npha target.", typed = "Al\n\nNpha target.";
    await delay();
    await caret("left", "Alpha", 2);
    await page.keyboard.press("Enter");
    await caret("right", "Beta", 4);
    await page.keyboard.type("R");
    await expectSides(at(split, ""), at(whole, "R"), "split beside typing while disconnected");
    await reconnect();
    await expectBoth(at(split, "R"), "split converges");
    await focus("left");
    await page.keyboard.type("N");
    await expectBoth(at(typed, "R"), "left continues in the new paragraph");
    await undo("left", [at(typed, "R"), at(split, "R")], "typing after the split");
    await undo("left", [at(split, "R"), at(whole, "R")], "the split");
    await redo("left", [at(split, "R"), at(whole, "R")], "the split");
    await undo("right", [at(split, "R"), at(split, "")], "typing beside the split");
    await redo("right", [at(split, "R"), at(split, "")], "typing beside the split");
  });

  // Bold on one side, typing outside it in the same paragraph on the other.
  await withPeers(async () => {
    const at = (r, word) => build({ alpha: `Alpha${r} ${word}.` });
    await delay();
    await toggleBold("left");
    await caret("right", "Alpha", 5);
    await page.keyboard.type("R");
    await expectSides(at("", native.bold), at("R", "target"), "bold beside typing while disconnected");
    await reconnect();
    await expectBoth(at("R", native.bold), "bold converges");
    const left = [at("R", native.bold), at("R", "target")];
    await undo("left", left, "bold");
    await redo("left", left, "bold");
    const right = [at("R", native.bold), at("", native.bold)];
    await undo("right", right, "typing beside bold");
    await redo("right", right, "typing beside bold");
  });

  // Bold toggled on one side, in either direction, while the other types inside
  // the word. Only delimiters are written, so the letter keeps its place.
  for (const [step, before, after] of [["bold", word => word, bold], ["unbold", bold, word => word]]) {
    const at = word => build({ alpha: `Alpha ${word}.` });
    await withPeers(async () => {
      await delay();
      await toggleBold("left");
      await caret("right", "target", 3);
      await page.keyboard.type("X");
      await expectSides(at(after("target")), at(before("tarXget")), `${step} around typing while disconnected`);
      await reconnect();
      await expectBoth(at(after("tarXget")), `${step} converges around typing`);
      const left = [at(after("tarXget")), at(before("tarXget"))];
      await undo("left", left, `${step} around typing`);
      await redo("left", left, `${step} around typing`);
      const right = [at(after("tarXget")), at(after("target"))];
      await undo("right", right, `typing inside ${step}`);
      await redo("right", right, `typing inside ${step}`);
    }, at(before("target")));
  }
}
