const first = "Alpha records the tide.";
const second = "Beta checks the wind.";
const firstEdit = "Alpha records the current.";
const secondEdit = "Beta checks the pressure.";

const paragraph = (env, text) => env.paper.getByText(text, { exact: true });

export default [
  {
    id: "workflow-11-collaboration",
    format: "markdown",
    body: [first, second].join("\n\n"),
    expected: [first, secondEdit].join("\n\n"),
    async run(env) {
      const peer = await env.openPeer();
      await paragraph(peer, first).waitFor();
      await paragraph(peer, second).waitFor();

      await env.page.bringToFront();
      await env.select("tide");
      await env.page.keyboard.insertText("current");
      await paragraph(peer, firstEdit).waitFor({ timeout: 10000 });

      await peer.page.bringToFront();
      await peer.select("wind");
      await peer.page.keyboard.insertText("pressure");

      for (const view of [env, peer]) {
        await paragraph(view, firstEdit).waitFor({ timeout: 10000 });
        await paragraph(view, secondEdit).waitFor({ timeout: 10000 });
      }

      await env.page.bringToFront();
      await env.key("Control+z");

      for (const view of [env, peer]) {
        await paragraph(view, first).waitFor({ timeout: 10000 });
        await paragraph(view, secondEdit).waitFor({ timeout: 10000 });
        await paragraph(view, firstEdit).waitFor({ state: "detached" });
      }
    },
  },
  {
    id: "workflow-12-paste",
    format: "markdown",
    body: "Morning summary below.\n\nArchive stays intact.",
    expected: "Morning report follows.\n\nWaves rose.\n\nWind held steady. See below.\n\nArchive stays intact.",
    async run(env) {
      await env.select("summary");
      // Dispatch a page-local paste so concurrent cases and the system clipboard stay isolated.
      await env.paper.evaluate(element => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", "report follows.\n\nWaves fell.\n\nWind held steady. See");
        element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
      });
      for (const text of ["Morning report follows.", "Waves fell.", "Wind held steady. See below."]) {
        await paragraph(env, text).waitFor();
      }
      await env.select("fell");
      await env.page.keyboard.insertText("rose");
    },
    async check(env) {
      for (const text of ["Morning report follows.", "Waves rose.", "Wind held steady. See below.", "Archive stays intact."]) {
        await paragraph(env, text).waitFor();
      }
    },
  },
];
