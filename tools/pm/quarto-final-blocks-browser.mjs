import assert from "node:assert/strict";

const around = body => `Before stays.\n\n${body}\n\nAfter stays.\n`;
const video = '<video src="demo.mp4"></video>';
const shortcode = '{{< video https://youtu.be/VIDEO_ID\ntitle="Video title"\nstart="30"\naspect-ratio="16x9"\nwidth="100%"\n>}}';

/** Literal Quarto div prose and native media objects retain their exact owners. */
export async function checkFinalBlocks(page) {
  const editor = page.locator(".pm-paper .ProseMirror");
  const sourceIs = async expected => {
    await page.waitForFunction(value => window.currentText() === value, expected);
    assert.equal(await page.evaluate(() => window.currentText()), expected);
  };
  const mount = async source => {
    await page.evaluate(source => window.mountCustomPaper("quarto", source), source);
    await editor.waitFor({ state: "visible" });
    await sourceIs(source);
  };
  const undo = async expected => {
    await editor.focus();
    await page.keyboard.press("Control+z");
    await sourceIs(expected);
  };
  const typeAfter = async (text, offset, typed) => {
    await editor.locator("p").filter({ hasText: text }).click();
    await page.keyboard.press("Home");
    for (let at = 0; at < offset; at++) await page.keyboard.press("ArrowRight");
    await page.keyboard.type(typed);
  };

  // The browser host normalizes newlines on mount. Planner tests cover CRLF.
  const prose = around("::: {#my-part}\nPlain *text* remains editable.\n:::");
  await mount(prose);
  await typeAfter("Plain text remains editable.", 9, "X");
  await sourceIs(prose.replace("*text*", "*texXt*"));
  await undo(prose);
  await typeAfter("Plain text remains editable.", 19, "Y");
  await sourceIs(prose.replace("editable", "Yeditable"));
  await undo(prose);

  const media = around(`::: {#vid-demo}\n${video}\n\nDemo video.\n:::\n\nSee @vid-demo.`);
  await mount(media);
  await editor.locator(".pm-raw-block").click();
  const dialog = page.locator("dialog.pm-object-editor");
  await dialog.waitFor();
  assert.equal((await dialog.locator("textarea").inputValue()).trim(), video);
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  const removed = media.replace(video + "\n\n", "");
  await sourceIs(removed);
  await undo(media);
  await typeAfter("Demo video.", "Demo".length, " revised");
  await sourceIs(media.replace("Demo video.", "Demo revised video."));

  const source = around(shortcode);
  await mount(source);
  await editor.locator(".pm-raw-inline").click();
  await dialog.waitFor();
  const input = dialog.locator("textarea");
  assert.equal((await input.inputValue()).replaceAll("\r\n", "\n"), shortcode);
  await input.fill((await input.inputValue()).replace('title="Video title"', 'title="Revised video"'));
  await input.press("Control+Enter");
  const revised = source.replace('title="Video title"', 'title="Revised video"');
  await sourceIs(revised);
  await undo(source);
  await typeAfter("After stays.", "After".length, " revised");
  await sourceIs(source.replace("After stays.", "After revised stays."));
  await mount(revised);
  await sourceIs(revised);
}
