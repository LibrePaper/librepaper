// Installed only by the manual runner, on its disposable Visual fixture page.
export async function record({ page, paper }) {
  await page.bringToFront();
  console.error("Record edits in Visual. Press F8 to finish or Escape outside a source dialog to abort.");
  const result = await paper.evaluate(editor => new Promise(resolve => {
    const scope = new AbortController();
    const steps = [];
    const sourceControl = ".pmv2-link-source, .pmv2-figure-source";
    const dialogSelector = "dialog.pmv2-source-overlay[open]";
    const navigation = new Set([
      "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown",
    ]);
    const editing = new Set(["Backspace", "Delete", "Enter", "Tab"]);
    let overlay;
    let pointerStart;
    let typing = false;
    let lastAction;

    function listen(name, handler) {
      document.addEventListener(name, event => {
        if (event.isTrusted) handler(event);
      }, { capture: true, signal: scope.signal });
    }

    function finish(error) {
      scope.abort();
      resolve(error ? { error } : { steps });
    }

    function unsupported(event, action) {
      event.preventDefault();
      event.stopImmediatePropagation();
      finish("Unsupported recording action: " + action);
    }

    function beforeAction(at = performance.now()) {
      const gap = lastAction === undefined ? 0 : Math.round(at - lastAction);
      if (gap >= 400) {
        steps.push(["wait", Math.min(gap, 1500)]);
        typing = false;
      }
      lastAction = at;
    }

    function append(step, at) {
      beforeAction(at);
      typing = false;
      steps.push(step);
    }

    function dialog() {
      return document.querySelector(dialogSelector);
    }

    function inScope(event) {
      return editor.contains(event.target) || Boolean(overlay && dialog()?.contains(event.target));
    }

    function select() {
      const selection = window.getSelection();
      if (!selection.rangeCount || !editor.contains(selection.anchorNode) || !editor.contains(selection.focusNode)) {
        finish("Selection leaves the Visual editor.");
        return;
      }
      function offset(node, position) {
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.setEnd(node, position);
        return range.toString().length;
      }
      const anchor = offset(selection.anchorNode, selection.anchorOffset);
      const focus = offset(selection.focusNode, selection.focusOffset);
      const all = editor.textContent;
      const start = Math.min(anchor, focus);
      const end = Math.max(anchor, focus);
      if (selection.isCollapsed && selection.anchorNode.nodeType !== Node.TEXT_NODE) {
        finish("Cannot anchor a caret without a text node.");
        return;
      }
      // Give the replay locator local context and disambiguate with its
      // non-overlapping occurrence count. Include at least one character.
      const from = Math.max(0, start - 24);
      const atTextEnd = selection.isCollapsed && anchor > 0 &&
        selection.anchorOffset === selection.anchorNode.length;
      const text = all.slice(from, atTextEnd ? end : end + 24);
      if (!text) {
        finish("Cannot anchor a selection in an empty editor.");
        return;
      }
      let occurrence = 0;
      let at = all.indexOf(text);
      while (at >= 0 && at < from) {
        at = all.indexOf(text, at + text.length);
        occurrence++;
      }
      if (at !== from) {
        finish("Selection context overlaps an earlier occurrence.");
        return;
      }
      append(["select", text, anchor - from, focus - from, occurrence]);
    }

    listen("pointerdown", event => {
      pointerStart = editor.contains(event.target) && !event.target.closest(sourceControl);
    });
    listen("pointerup", event => {
      if (!pointerStart) return;
      pointerStart = false;
      if (event.button !== 0 || !editor.contains(event.target)) {
        unsupported(event, "pointer selection outside Visual or secondary click");
        return;
      }
      // Let Chromium settle the pointer selection before reading its endpoints.
      setTimeout(() => {
        if (!scope.signal.aborted) select();
      }, 0);
    });

    listen("keydown", event => {
      const activeDialog = dialog();
      if (event.key === "F8" || event.key === "Escape" && !activeDialog) {
        event.preventDefault();
        event.stopImmediatePropagation();
        finish(event.key === "F8" && !overlay ? null : "Visual recording aborted.");
        return;
      }
      if (!inScope(event) || overlay) return;
      const { key, shiftKey, ctrlKey, metaKey, altKey } = event;
      if (["Shift", "Control", "Meta", "Alt"].includes(key)) return;
      if (activeDialog || event.target.closest(sourceControl) || altKey || ctrlKey && metaKey) {
        unsupported(event, "keyboard action");
        return;
      }
      const modified = ctrlKey || metaKey;
      const shortcut = modified && /^[abiuyz]$/i.test(key);
      if (shortcut || !modified && (navigation.has(key) || editing.has(key))) {
        append(["key", [
          ctrlKey && "Control", metaKey && "Meta", shiftKey && "Shift",
          shortcut ? key.toUpperCase() : key,
        ].filter(Boolean).join("+")]);
      } else if (modified || key.length !== 1) {
        unsupported(event, "keyboard action");
      }
    });

    for (const action of ["paste", "cut", "drop", "compositionstart"]) {
      listen(action, event => {
        if (inScope(event)) unsupported(event, action);
      });
    }
    listen("beforeinput", event => {
      if (!inScope(event)) return;
      const { inputType, data } = event;
      if (inputType === "insertText" && data && !event.isComposing) {
        if (!overlay) {
          beforeAction();
          if (typing) steps.at(-1)[1] += data;
          else steps.push(["type", data]);
          typing = true;
        }
      } else if (!["insertLineBreak", "insertParagraph", "deleteContentBackward", "deleteContentForward",
        "historyUndo", "historyRedo"].includes(inputType) || event.isComposing) {
        unsupported(event, "input method");
      }
    });

    listen("click", event => {
      const activeDialog = dialog();
      if (activeDialog) {
        if (!overlay) return unsupported(event, "source dialog opened outside a source control");
        const action = event.target.closest("[data-pmv2-object]")?.dataset.pmv2Object;
        if (!action) return;
        if (!["apply", "cancel"].includes(action)) return unsupported(event, "source dialog action");
        overlay.after = action === "apply" ? activeDialog.querySelector("textarea").value : null;
        return;
      }
      const control = event.target.closest(sourceControl);
      if (control && editor.contains(control)) {
        const index = [...editor.querySelectorAll(sourceControl)].indexOf(control);
        const openedAt = performance.now();
        setTimeout(() => {
          if (scope.signal.aborted) return;
          const opened = dialog();
          const field = opened?.querySelector("textarea");
          if (!field) {
            finish("Source control did not open its textarea.");
            return;
          }
          overlay = { index, before: field.value, after: null };
          opened.addEventListener("close", () => {
            append(["overlay", overlay.index, overlay.before, overlay.after], openedAt);
            lastAction = performance.now();
            overlay = null;
          }, { once: true, signal: scope.signal });
          opened.addEventListener("cancel", () => { overlay.after = null; }, { signal: scope.signal });
        });
        return;
      }
      const toolbar = event.target.closest(".pm-app-toolbar .band-items");
      if (toolbar) {
        const button = event.target.closest("button");
        const label = button?.getAttribute("aria-label") || button?.getAttribute("aria-labelledby")
          ?.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? "").join(" ").trim() ||
          button?.textContent.trim();
        if (!label || button.matches('.pm-heading-control, [aria-haspopup]:not([aria-haspopup="false"])')) {
          return unsupported(event, "toolbar menu");
        }
        append(["button", label]);
      } else if (!editor.contains(event.target)) {
        unsupported(event, "click outside Visual");
      }
    });
  }));
  if (result.error) throw Error(result.error);
  return result.steps;
}
