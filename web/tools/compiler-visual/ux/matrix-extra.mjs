const formats = ["markdown", "quarto", "typst", "latex", "html"];
const cases = [];
export default cases;

function list(format, items, ordered = false) {
  if (format === "latex") {
    const environment = ordered ? "enumerate" : "itemize";
    const entries = items.map(text => "\\item " + text).join("\n");
    return "\\begin{" + environment + "}\n" + entries + "\n\\end{" + environment + "}";
  }
  if (format === "html") {
    const tag = ordered ? "ol" : "ul";
    const entries = items.map(text => "<li>" + text + "</li>").join("");
    return "<" + tag + ">" + entries + "</" + tag + ">";
  }
  return items.map((text, index) => {
    const marker = ordered ? (format === "typst" ? "+" : (index + 1) + ".") : "-";
    return marker + " " + text;
  }).join("\n");
}

for (const format of formats) {
  const paragraph = text => format === "html" ? "<p>" + text + "</p>" : text;
  const join = blocks => blocks.join(format === "html" ? "" : "\n\n");
  const prose = (...paragraphs) => join(paragraphs.map(paragraph));
  const bullets = (...items) => list(format, items);
  const numbered = (...items) => list(format, items, true);

  function add(id, body, expected, run) {
    cases.push({ id: "journey-extra-" + id, format, body, expected, run });
  }

  add("checklist-repeat",
    bullets("Inspect port seal.", "Inspect port seal.", "Record gauge."),
    bullets("Confirm port seal.", "Inspect starboard seal.", "Record gauge!"),
    async ({ select, key, type }) => {
      await select("port", 4, 0, 1);
      await type("starboard");
      await select("Inspect");
      await type("Confirm");
      await select("gauge.", 5, 5);
      await key("Delete");
      await type("!");
    });

  add("numbered-revision",
    join([paragraph("Before departure."), numbered("Fill tank.", "Read gauge.", "Sign log.")]),
    join([paragraph("Before launch."), numbered("Fill both tanks.", "Read gauge twice.", "Sign log.")]),
    async ({ select, key, type }) => {
      await select("Read gauge.", 10, 10);
      await type(" twice");
      await select("tank");
      await key("ArrowRight");
      await type("s");
      await select("tanks", 0, 0);
      await type("both ");
      await select("departure");
      await type("launch");
    });

  add("list-boundary",
    join([paragraph("Open the room."), bullets("Check doors.", "Check lamps."), paragraph("Exit the room.")]),
    join([paragraph("Open the west room."), bullets("Check doors!", "Test lamps."), paragraph("Exit the east room.")]),
    async ({ select, key, type }) => {
      await select("doors.", 6, 6);
      await key("Shift+ArrowLeft");
      await type("!");
      await select("Check lamps.", 0, 5);
      await type("Test");
      await select("room.", 0, 0, 1);
      await type("east ");
      await select("room.", 0, 0);
      await type("west ");
    });

  add("reverse-and-collapse",
    prose("Trial uses a dry filter.", "Trial uses a wet filter."),
    prose("Trial uses a fresh dry filter.", "Trial uses a clean filter."),
    async ({ select, key, type }) => {
      await select("wet", 3, 0);
      await type("clean");
      await select("dry", 3, 0);
      await key("ArrowLeft");
      await type("fresh ");
    });

  add("repeat-out-of-order",
    prose("Status pending.", "Status pending.", "Status pending.", "Status pending."),
    prose("Status queued.", "Status pending.", "Status reviewed.", "Status archived."),
    async ({ select, type }) => {
      await select("pending", 0, 7, 3);
      await type("archived");
      await select("pending", 7, 0, 2);
      await type("reviewed");
      await select("pending");
      await type("queued");
    });

  add("punctuation-repair", prose("Pack maps; then leave.", "Bring boots."),
    prose("Pack maps, then depart!", "Bring boots?"),
    async ({ select, key, type }) => {
      await select("maps;", 5, 5);
      await key("Backspace");
      await type(",");
      await select("leave.", 6, 0);
      await type("depart!");
      await select("boots.", 5, 5);
      await key("Shift+ArrowRight");
      await type("?");
    });

  add("delete-to-shorter-name",
    prose("Notify team A later.", "Notify team B later."),
    prose("Notify team A today.", "Notify crew today."),
    async ({ select, key, type }) => {
      await select("team B", 6, 0);
      await key("Backspace");
      await type("crew");
      await select("later", 0, 5, 1);
      await type("today");
      await select("later");
      await type("today");
    });

  add("cursor-around-comma", prose("Sift flour, sugar and salt."),
    prose("Sift flour, fine sugar, and sea salt."),
    async ({ select, key, type }) => {
      await select("sugar");
      await key("ArrowRight");
      await type(",");
      await select("sugar", 5, 0);
      await key("ArrowLeft");
      await type("fine ");
      await select("salt", 0, 0);
      await type("sea ");
    });

  const intervening = Array.from({ length: 100 }, (_, index) =>
    "Sampling window " + (index + 1) + ". Notes are filed by time.");
  add("distant-bookends",
    prose("Start of log. Gauge reads low.", ...intervening, "End of log. Gauge reads low."),
    prose("Start of log. Gauge reads steady.", ...intervening, "End of log. Gauge reads high!"),
    async ({ select, key, type, paper }) => {
      await paper.getByText("End of log. Gauge reads low.", { exact: true }).scrollIntoViewIfNeeded();
      await select("low.", 4, 0, 1);
      await type("high.");
      await paper.getByText("Start of log. Gauge reads low.", { exact: true }).scrollIntoViewIfNeeded();
      await select("low");
      await type("steady");
      await paper.getByText("End of log. Gauge reads high.", { exact: true }).scrollIntoViewIfNeeded();
      await select("high.", 5, 5);
      await key("Shift+ArrowLeft");
      await type("!");
    });

  add("keyboard-paragraph-return",
    prose("Open valve slowly.", "Close valve firmly."),
    prose("Open valve gently!", "Close valve firmly?"),
    async ({ select, key, type }) => {
      await select("slowly", 6, 0);
      await type("gently");
      await key("Shift+ArrowRight");
      await type("!");
      await select("firmly", 6, 6);
      await key("Delete");
      await type("?");
    });
}
