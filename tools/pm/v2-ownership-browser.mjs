import assert from "node:assert/strict";

/** Standalone V2 ownership transitions, with native typing and native caret checks. */
export async function checkV2Ownership(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const mount = async (format, source) => {
    await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
    await page.locator(".pmv2-content").waitFor({ state: "visible" });
  };
  const sourceIs = async expected => {
    await page.waitForFunction(value => window.pmV2Demo.source === value, expected);
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), expected);
  };
  const caretIs = async offset => {
    assert.deepEqual(await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection()), { anchor: offset, head: offset });
  };
  const select = async offset => {
    assert.equal(await page.evaluate(at => window.pmV2Demo.editor.selectSource(at), offset), true);
    await caretIs(offset);
  };
  const undo = async expected => {
    await page.keyboard.press("Control+z");
    await sourceIs(expected);
  };

  // Identical labels require the second native owner, followed by its own body.
  let source = "\\begin{description}\n  \\item[Repeated label] First body.\n  \\item[Repeated label] Second body.\n\\end{description}\n\nFollowing.";
  await mount("latex", source);
  let at = source.lastIndexOf("Repeated label") + "Repeated label".length;
  await select(at);
  await page.keyboard.type("%");
  source = source.slice(0, at) + "\\%" + source.slice(at);
  await sourceIs(source);
  await caretIs(at + 2);
  const escaped = source;
  await page.keyboard.type("z");
  source = source.slice(0, at + 2) + "z" + source.slice(at + 2);
  await sourceIs(source);
  await caretIs(at + 3);
  await undo(escaped);
  await caretIs(at + 2);
  source = escaped;
  at = source.indexOf("Second body") + "Second body".length;
  await select(at);
  await page.keyboard.type("X");
  source = source.slice(0, at) + "X" + source.slice(at);
  await sourceIs(source);
  await caretIs(at + 1);
  at = source.indexOf("Following") + 9;
  await select(at);
  await page.keyboard.type("Y");
  await sourceIs(source.slice(0, at) + "Y" + source.slice(at));
  await caretIs(at + 1);

  // A colon changes plain YAML to quoted YAML; dollars in the code are unrelated.
  source = '```{r}\n#| label: df$z\n#| fig-subcap:\n#|   - Old\n#|   - Other\nplot(df$x, df$y)\n```\n\nFollowing.\n';
  await mount("quarto", source);
  at = source.indexOf("Old") + 3;
  await select(at);
  await page.keyboard.type(":");
  source = source.replace("- Old", '- "Old:"');
  await sourceIs(source);
  at = source.indexOf("Old:") + 4;
  await caretIs(at);
  const quoted = source;
  await page.keyboard.type("X");
  source = source.replace("Old:", "Old:X");
  await sourceIs(source);
  await caretIs(at + 1);
  await undo(quoted);
  await caretIs(at);
  source = quoted;
  at = source.indexOf("Other") + 5;
  await select(at);
  await page.keyboard.type("Y");
  source = source.slice(0, at) + "Y" + source.slice(at);
  await sourceIs(source);
  await caretIs(at + 1);
  at = source.indexOf("Following") + 9;
  await select(at);
  await page.keyboard.type("Z");
  await sourceIs(source.slice(0, at) + "Z" + source.slice(at));
  await caretIs(at + 1);

  source = 'The [important words]{.keyword lang="en"} stand out.\n\nFollowing.';
  await mount("markdown", source);
  at = source.indexOf("important words") + "important words".length;
  await select(at);
  await page.keyboard.type("#");
  source = source.slice(0, at) + "\\#" + source.slice(at);
  await sourceIs(source);
  await caretIs(at + 2);
  const spanEscaped = source;
  await page.keyboard.type("z");
  source = source.slice(0, at + 2) + "z" + source.slice(at + 2);
  await sourceIs(source);
  await caretIs(at + 3);
  await undo(spanEscaped);
  await caretIs(at + 2);
  source = spanEscaped;
  at = source.indexOf("Following") + 9;
  await select(at);
  await page.keyboard.type("X");
  await sourceIs(source.slice(0, at) + "X" + source.slice(at));
  await caretIs(at + 1);
}
