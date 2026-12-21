const first = "Alpha records the tide.";
const second = "Beta checks the wind.";
const firstEdit = "Alpha records the current.";
const secondEdit = "Beta checks the pressure.";

const paragraph = (env, text) => env.paper.getByText(text, { exact: true });

async function show(view, ...paragraphs) {
  for (const text of paragraphs) {
    await paragraph(view, text).waitFor({ timeout: 4500 });
  }
}

async function replace(view, before, after, occurrence = 0) {
  await view.select(before, 0, before.length, occurrence);
  await view.page.keyboard.insertText(after);
}

async function paste(view, text) {
  // Dispatch a page-local paste without changing the system clipboard.
  await view.paper.evaluate((element, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  }, text);
}

const cases = [];
for (const format of ["markdown", "quarto", "typst", "html", "latex"]) {
  const body = (...paragraphs) => format === "html"
    ? paragraphs.map(text => "<p>" + text + "</p>").join("")
    : paragraphs.join("\n\n");

  cases.push({
    id: "workflow-11-collaboration",
    format,
    body: body(first, second),
    expected: body(first, secondEdit),
    async run(env) {
      const peer = await env.openPeer();
      await show(peer, first, second);

      await env.page.bringToFront();
      await replace(env, "tide", "current");
      await show(peer, firstEdit);

      await peer.page.bringToFront();
      await replace(peer, "wind", "pressure");
      for (const view of [env, peer]) await show(view, firstEdit, secondEdit);

      await env.page.bringToFront();
      await env.key("Control+z");
      for (const view of [env, peer]) {
        await show(view, first, secondEdit);
        await paragraph(view, firstEdit).waitFor({ state: "detached" });
      }
    },
  });

  cases.push({
    id: "workflow-12-paste",
    format,
    body: body("Morning summary below.", "Archive stays intact."),
    expected: body("Morning report follows.", "Waves rose.", "Wind held steady. See below.", "Archive stays intact."),
    async run(env) {
      await env.select("summary");
      await paste(env, "report follows.\n\nWaves fell.\n\nWind held steady. See");
      await show(env, "Morning report follows.", "Waves fell.", "Wind held steady. See below.");
      await replace(env, "fell", "rose");
    },
    async check(env) {
      await show(env, "Morning report follows.", "Waves rose.", "Wind held steady. See below.", "Archive stays intact.");
    },
  });

  cases.push({
    id: "journey-peer-corrects-second-station",
    format,
    body: body("North station reports rain.", "South station reports rain."),
    expected: body("North station reports fog.", "South station reports snow."),
    async run(env) {
      const peer = await env.openPeer();
      await show(peer, "North station reports rain.", "South station reports rain.");

      await peer.page.bringToFront();
      await replace(peer, "rain", "snow", 1);
      await show(env, "North station reports rain.", "South station reports snow.");

      await env.page.bringToFront();
      await replace(env, "rain", "fog");
      await show(peer, "North station reports fog.", "South station reports snow.");
    },
    async check(env) {
      await show(env, "North station reports fog.", "South station reports snow.");
    },
  });

  cases.push({
    id: "journey-restore-reviewed-venue",
    format,
    body: body("Briefing in the annex.", "Doors open at noon."),
    expected: body("Briefing in the auditorium.", "Doors open at noon."),
    async run(env) {
      await replace(env, "annex", "auditorium");
      await show(env, "Briefing in the auditorium.", "Doors open at noon.");

      await env.key("Control+z");
      await show(env, "Briefing in the annex.", "Doors open at noon.");
      await paragraph(env, "Briefing in the auditorium.").waitFor({ state: "detached" });

      await env.key("Control+Shift+z");
      await show(env, "Briefing in the auditorium.", "Doors open at noon.");
    },
  });

  cases.push({
    id: "journey-paste-confirmed-inventory",
    format,
    body: body("Inventory status pending.", "Review scheduled for Friday."),
    expected: body("Inventory status six crates counted.", "Review scheduled for Monday."),
    async run(env) {
      await env.select("pending");
      await paste(env, "five crates counted");
      await show(env, "Inventory status five crates counted.", "Review scheduled for Friday.");

      await env.key("Control+z");
      await show(env, "Inventory status pending.", "Review scheduled for Friday.");
      await env.select("pending");
      await paste(env, "six crates counted");
      await show(env, "Inventory status six crates counted.");
      await replace(env, "Friday", "Monday");
    },
    async check(env) {
      await show(env, "Inventory status six crates counted.", "Review scheduled for Monday.");
    },
  });
}

export default cases;
