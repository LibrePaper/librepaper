// One task per ID across formats. The original source in the report is the fixture.
const scenarios = new Map();
export default scenarios;
const group = prefix => (id, title, steps) => scenarios.set(prefix + "-" + id, { title, steps });

const prose = group("prose");
prose("prepend", "Start a paragraph", "Type “Very ” before Early.");
prose("append", "Extend a paragraph", "Type “ More.” after the period in winds.");
prose("replace-backwards", "Replace a backward selection", "Select spring from right to left and type autumn.");
prose("overwrite-paragraph", "Rewrite a whole paragraph", "Select “Early spring winds.” and type “New report.”");
prose("second-occurrence", "Change only the second match", "Select the second Red and type Blue.");
prose("backspace-space", "Remove a space", "Press Backspace before spring.");
prose("forward-delete", "Delete the next letter", "Press Delete just before the s in winds.");
prose("delete-selection", "Delete a word and space", "Select spring with its trailing space and press Backspace.");
prose("shift-left", "Replace the last character", "Inside winds, press End, Shift+Left, then type !.");
prose("home-arrow", "Change the first letter", "Inside spring, press Home, Shift+Right, then type e.");
for (const [id, title, word] of [["accented", "Accented letters", "café"], ["cjk", "Chinese characters", "春風"], ["emoji", "Emoji", "🌊"]])
  prose(id, title, "Select spring and type " + word + ".");
prose("combining-backspace", "Delete a combined character", "Replace spring and its trailing space with e plus a combining acute accent. Press Backspace once.");
prose("currency", "Type a literal dollar sign", "Type $ immediately before 20.");
prose("ampersand", "Type a literal ampersand", "Select and in “Rain and wind.” and type &.");
prose("pause-resume", "Resume typing after refresh", "Before winds, type se, pause one second, then type “a ”.");
prose("undo-redo", "Continue after undo and redo", "Before the s in winds, type X. Pause, press Ctrl+Z then Ctrl+Shift+Z, pause again and type a space.");
prose("paste-word", "Paste a word", "Select spring and paste autumn as plain text.");
prose("paste-paragraphs", "Paste two paragraphs", "Select spring and paste autumn, a blank line and Soft as plain text.");
prose("across-paragraphs", "Delete across paragraphs", "Select from the start of sea through the space after Strong. Press Backspace.");
prose("mode-roundtrip", "Edit after switching modes", "Switch to Source and back to Visual. Replace winds with breezes.");

const mark = group("marks");
for (const [tag, label] of Object.entries({ strong: "Bold", em: "Italic", sup: "Superscript", sub: "Subscript" })) {
  mark(tag + "-backward", label + " on a backward selection", "Select Beta from right to left and choose " + label + ".");
  mark(tag + "-remove", "Remove " + label.toLowerCase(), "Select the formatted Beta and choose " + label + " again.");
}
for (const [tag, label, key] of [["strong", "Bold", "B"], ["em", "Italic", "I"]])
  mark(tag + "-shortcut", label + " shortcut", "Select Beta and press Ctrl+" + key + ".");
for (const [id, title, button] of [
  ["mid-bold-italic", "Italic inside bold", "Italic"], ["mid-bold-remove", "Remove bold from one word", "Bold"],
  ["bold-sub-italic", "Italic within a bold subscript", "Italic"], ["bold-add-sub", "Subscript inside bold", "Subscript"],
  ["sub-to-super", "Switch subscript to superscript", "Superscript"], ["link-label", "Bold part of a link label", "Bold"],
]) mark(id, title, "Select only Beta and choose " + button + ".");
for (const [id, style] of [["cross-emphasis", "italic"], ["mixed-bold", "bold"]])
  mark(id, "Bold across an existing " + style + " word", "Select Alpha Beta Gamma together and choose Bold.");
mark("type-inside-italic", "Type inside italics", "Place the caret after Be in Beta and type New.");
mark("pending-italic", "Turn on italics before typing", "After the comma, choose Italic and type “ New” with a leading space.");

const block = group("block");
for (const [id, title] of [["split", "Split a paragraph"], ["split-bullet", "Split a bullet"]])
  block(id, title, "Press Enter between Alpha and Beta.");
block("backspace-join", "Join paragraphs with Backspace", "Press Backspace at the start of Beta.");
block("delete-join", "Join paragraphs with Delete", "Press Delete at the end of Alpha.");
block("remove-empty", "Remove a new paragraph", "After Alpha, press Enter. Pause half a second, press Backspace and type X.");
block("heading", "Turn text into a heading", "Select Alpha and choose Heading 2.");
for (const [id, title, button] of [
  ["change-level", "Promote a heading", "Heading 1"], ["heading-prose", "Return a heading to prose", "Paragraph"],
  ["bullet", "Make a bullet", "Bulleted list"], ["numbered", "Make a numbered item", "Numbered list"],
  ["convert-bullet", "Convert a bullet to a number", "Numbered list"], ["unwrap-bullet", "Remove a bullet", "Bulleted list"],
]) block(id, title, "Click inside Alpha and choose " + button + ".");
for (const [id, title, action] of [
  ["after-heading", "Write below a heading", ""], ["new-heading", "Start a new heading", "choose Heading 2 and "],
  ["new-bullet", "Start a new list", "choose Bulleted list and "],
]) block(id, title, "After Alpha, press Enter, then " + action + "type Beta.");
block("bullet-middle", "Insert a bullet between items", "After Alpha, press Enter and type Mid.");
block("leave-list", "Exit a list", "After Beta, press Enter twice and type Gamma.");
block("rejoin-list", "Rejoin a broken list", "After Alpha, press Enter and Backspace. Pause, press Backspace again, then type X.");
block("indent", "Nest a bullet", "Press Tab at the start of Beta.");
block("outdent", "Lift a nested bullet", "Press Shift+Tab at the start of Beta.");
block("continue-numbered", "Continue numbering", "After Beta, press Enter and type Gamma.");
block("edit-quote", "Edit quoted text", "Inside the quote, type X after Al in Alpha.");

const cell = group("table");
cell("header", "Rename a column", "Replace Region with Area.");
cell("insert-middle", "Correct a cell typo", "Insert o after N in Nrth.");
cell("second-duplicate", "Change only the second identical number", "Replace 124 in the South row with 302.");
cell("reverse-selection", "Replace part of a cell backward", "Select outh in South from right to left and type OUTH.");
cell("decimal", "Add a decimal", "Append .5 to the first 124.");
cell("clear", "Clear a cell", "Select North and press Backspace.");
cell("clear-retype", "Refill a cleared cell", "Select North, press Delete, wait about half a second and type East.");
cell("fill-empty", "Fill an empty cell", "Click the first empty cell under Region and type West.");
cell("tab-edit", "Move to the next cell", "After No in North, press Tab and type 6.");
cell("tab-next-row", "Tab across rows", "After 12 in the first 124, press Tab and type “Far ”.");
cell("backtab-edit", "Move to the previous cell", "After 1 in the second 124, press Shift+Tab and type “Far ”.");
cell("backspace-at-start", "Keep the previous cell intact", "Press Backspace at the start of South.");
cell("delete-at-end", "Keep the next cell intact", "Press Delete at the end of North.");
cell("undo-replace", "Undo a cell replacement", "Replace North with West in one insertion. Wait half a second and press Ctrl+Z.");
cell("literal-delimiter", "Type a table delimiter as text", "After No in North, type | in Markdown or Quarto, ] in Typst, or & in HTML or LaTeX.");
cell("bold", "Format cell text", "Select North and choose Bold.");
cell("edit-bold", "Preserve bold while typing", "Select the last h in the bold North and type hern.");

const eq = group("equation");
for (const [id, title, which] of [
  ["display-edit", "Edit a standalone equation", "the standalone equation"],
  ["inline-edit", "Edit an inline equation", "the inline equation"],
  ["repeat-second", "Edit the second identical equation", "only the second equation"],
  ["after-unicode", "Edit an equation after multilingual text", "the equation after Été 東京"],
]) eq(id, title, "Click " + which + ", change 7 to 9 and choose Apply.");
eq("prose-before", "Edit text before a formula", "Replace Compare with Test.");
eq("prose-after", "Edit text after a formula", "Replace now with later.");
eq("cut-paste", "Move an equation", "Select the equation and press Ctrl+X. After “Later.” press Enter, then Ctrl+V.");
for (const [id, kind] of [["delete", "standalone"], ["inline-delete", "inline"]])
  eq(id, "Delete a" + (kind === "inline" ? "n " : " ") + kind + " equation", "Click the equation and choose Delete in the overlay.");
eq("cancel", "Discard an equation edit", "Click the equation, change 7 to 9 and choose Cancel.");
eq("undo", "Undo an equation edit", "Apply the change from 7 to 9. Once 9 appears, press Ctrl+Z.");
eq("inline-to-display", "Convert inline math to display math", "Open the inline equation, change x+7 to x+9 with display delimiters and choose Apply.");
for (const [id, title, where] of [
  ["start", "Insert before a paragraph", "Place the caret before First"],
  ["middle", "Insert inside a paragraph", "Place the caret immediately after First"],
  ["replace", "Replace text with an equation", "Select word"],
  ["end", "Insert after a paragraph", "Place the caret after the final period"],
]) eq("insert-" + id, title, where + ". Choose Display equation, type y+9 over the placeholder and choose Apply.");

const fn = group("function");
for (const [id, title, expression] of [
  ["short", "Generate three words", "#lorem(3)"], ["long", "Generate 123 words", "#lorem(123)"],
  ["empty", "Insert an empty result", "#lorem(0)"], ["calculation", "Evaluate a square root", "#calc.sqrt(81)"],
  ["nested", "Evaluate nested functions", "#str(calc.sqrt(81))"],
]) fn("type-" + id, title, "Type " + expression + " directly before end.");
fn("shorten", "Shorten generated text", "Click the generated text, change #lorem(10) to #lorem(3) and choose Apply.");
fn("cancel", "Discard a function edit", "Click the generated text, change #lorem(10) to #lorem(3) and choose Cancel.");
fn("delete", "Delete a complete function call", "Click the generated text and choose Delete. Check for a leftover #.");
fn("replace-with-prose", "Replace a call with prose", "Click the generated text, replace the full expression with literal and choose Apply.");
fn("second-duplicate", "Edit the second identical call", "Click the second generated paragraph, replace the call with #lorem(2) and choose Apply.");
fn("prefix", "Type before a function", "Put the caret immediately before the generated text and type “Study ”.");
fn("suffix", "Type after a function", "Put the caret immediately after the generated text and type “ done.”");
fn("edit-argument", "Edit an argument inside strong text", "Select Harbour and type Coast.");
const macro = group("macro");
macro("argument", "Edit a macro argument", "Replace Harbour with Coast.");
macro("neighbor", "Edit prose beside a macro", "Replace area with Coast, keeping Canada intact.");
macro("repeated-argument", "Protect a repeated macro argument", "Select the first Harbour and type Coast. The shared argument should remain unchanged.");

prose("replacement-shares-suffix", "Replace a phrase with a shared suffix", "Replace “algebraic patterns” with “symbolic calculations”.");
prose("replacement-shares-adjacent-space", "Replace text across a sentence break", "Replace “. Type” with “. Enter”, including the period and space in the selection.");
block("numbered-heading-text", "Rename a numbered heading", "Replace Alpha with Beta in the heading. Check that the number and reference still render.");

const math = group("math");
for (const [id, title, where, button] of [
  ["display-edit", "Edit the standard error formula", "the displayed standard error equation", "Apply"],
  ["inline-edit", "Edit the inline sample size", "the sample size in the first inline equation", "Apply"],
  ["cancel", "Discard a formula change", "the displayed standard error equation", "Cancel"],
  ["repeated-edit-second", "Edit the second identical formula", "only the second inline sample size", "Apply"],
]) math(id, title, "Click " + where + ", change n to k and choose " + button + ".");
math("display-pencil-edit", "Edit a display equation with its pencil",
  "Click Edit source beside the displayed standard error equation. Change n to k and choose Apply.");
math("display-pencil-cancel", "Cancel an equation edit opened with its pencil",
  "Click Edit source beside the displayed standard error equation. Change n to k and choose Cancel.");

const figure = group("fig");
figure("tutorial-caption", "Edit the tutorial image caption",
  "In Markdown, Typst or LaTeX, replace “loaded” with “linked”. In Quarto, replace “The LibrePaper icon” with “The project icon”. In HTML, replace “A relative image asset in the project.” with “A local image asset in the project.”");
figure("repeated-image-second-caption", "Edit the second image caption", "Replace “Second project image.” with “Second local image.”");
figure("prose-after-figure", "Edit prose after the figure", "Replace “Welcome” with “Greetings”.");
figure("heading-after-figure", "Rename the heading after the figure", "Replace “Source and preview” with “Source and draft”.");
figure("typst-pencil-resize", "Resize the Typst figure twice in Visual",
  "Use Edit source to change the figure width from 24% to 48%, then to 12%. Check the image size after each edit in Visual and Preview.");
figure("typst-pencil-absolute-size", "Set the Typst figure size in physical units",
  "Use Edit source to set the width to 4cm, then 120pt, then replace the width with a height of 2cm. Check the image size in Visual after each edit.");
figure("pencil-cancel", "Cancel an image edit opened with its pencil",
  "Click Edit source beside the tutorial image. Change the image filename and choose Cancel.");

const ref = group("ref");
ref("before-citation", "Edit prose before a citation", "Replace “algebraic patterns” with “algebraic forms”.");
ref("second-citation-context", "Edit prose near the second identical citation", "Replace the second “algebraic patterns” with “symbolic calculations”.");
ref("after-citation", "Edit prose after a citation",
  "Replace “. Type” with “. Enter”. In HTML, replace “HTML has no citation processor” with “HTML has no built-in citation processor”.");
ref("portable-link-text", "Rename the rendering guide link", "Replace “Read the rendering guide in this project” with “Read the project rendering guide”.");
ref("caption-near-link", "Edit text near the rendering guide link", "Replace “Change the caption” with “Revise the caption”.");
ref("cross-reference-context", "Edit prose next to a cross-reference",
  "In Quarto, replace “is a relative project asset” with “is a shared project asset”. In Typst, replace “for the calculation” with “for the derivation”. In LaTeX, replace “shows how a labelled equation” with “shows why a labelled equation”.");
ref("cross-reference-target", "Rename a cross-reference target",
  "In Quarto, replace “The LibrePaper icon” with “The project icon”. In Typst or LaTeX, replace “A small scientific example” with “Estimating standard error”. In HTML, replace “Notes by the Translator” with “Translator's Notes”.");
ref("cross-reference-link-text", "Rename a cross-reference link", "Replace “Lovelace, 1843” with “Ada Lovelace, 1843”.");

const rich = group("rich");
for (const [id, title, before, after] of [
  ["heading", "Rename the scientific example section", "A small scientific example", "A practical example"],
  ["checklist", "Edit a checklist item", "Open this file in the browser", "Open this project in the browser"],
  ["other-clients", "Rename the clients section", "Working with other clients", "Working across clients"],
  ["citation-prose", "Edit prose near a bibliography citation", "Analytical Engine", "Counting Engine"],
]) rich(id, title, "Replace “" + before + "” with “" + after + "”.");
rich("apply-bold", "Bold text in the tutorial", "Select “this sentence” and choose Bold.");

const typstMark = group("marks-typst");
for (const [spacing, spaceLabel] of [["double-space", "two spaces"], ["single-space", "one space"]]) {
  for (const [selection, label, selected] of [
    ["whole", "the whole paragraph", "Blah blah OK?"],
    ["inside", "the bold word", "blah"],
    ["partial", "part of the bold word", "la"],
    ["cross-left", "the start of the bold span", "ah bl"],
    ["cross-right", "the end of the bold span", "ah O"],
  ]) {
    for (const button of ["Bold", "Italic"]) {
      typstMark(spacing + "-" + selection + "-" + button.toLowerCase(),
        button + " on " + label + " (" + spaceLabel + ")",
        "Select “" + selected + "” and choose " + button + ". Preserve " + spaceLabel + " before “OK?”.");
    }
  }
  for (const [first, second] of [["Italic", "Bold"], ["Bold", "Italic"]]) {
    typstMark(spacing + "-whole-" + first.toLowerCase() + "-then-inner-" + second.toLowerCase(),
      first + " paragraph, then " + second.toLowerCase() + " word (" + spaceLabel + ")",
      "Select the whole paragraph and choose " + first + ". Then select only “blah” and choose " + second + ".");
  }
}

const polish = group("polish");
polish("tutorial-checkboxes", "Toggle tutorial checklist items",
  "Clear the first item and check the second. Verify the saved source and the ordinary bullet label.");
polish("html-project-frame", "Preview a project table while editing prose",
  "Change Welcome to Greetings. Verify that the project iframe shows the table and the new prose, without running authored handlers.");
polish("latex-references", "Read the citation and bibliography",
  "Verify that the citation and bibliography each show one marker and that the bibliography entry reads continuously.");

const mdObject = group("md-object");
mdObject("link-edit", "Change a Markdown link destination",
  "Open Edit source beside the rendering guide link, append #where-rendering-happens to its destination and choose Apply.");
mdObject("link-second", "Change the second identical link destination",
  "Open Edit source beside the second rendering guide link, append #where-rendering-happens to its destination and choose Apply.");
mdObject("link-cancel", "Cancel a Markdown link edit",
  "Open Edit source beside the rendering guide link, append #where-rendering-happens to its destination and choose Cancel.");
mdObject("citation-edit", "Change a Markdown citation key",
  "Open Edit source beside the Lovelace citation, change lovelace1843 to hopper1952 and choose Apply.");
mdObject("citation-second", "Change the second identical citation",
  "Open Edit source beside the second Lovelace citation, change lovelace1843 to hopper1952 and choose Apply.");
mdObject("citation-cancel", "Cancel a Markdown citation edit",
  "Open Edit source beside the Lovelace citation, change lovelace1843 to hopper1952 and choose Cancel.");

const texObject = group("tex-object");
texObject("macro", "Edit a generated macro expansion",
  "Click Edit source for Harbour. Change the command to \\coast{} and choose Apply.");
texObject("macro-second", "Edit only the second identical macro expansion",
  "Click Edit source beside the second Harbour. Change the command to \\coast{} and choose Apply. Check that the first Harbour remains.");
texObject("macro-argument", "Edit the argument of a macro",
  "Click Edit source for the bold Harbour. Change the argument to Coast and choose Apply.");
texObject("href", "Change a LaTeX link and its label",
  "Click Edit source for Old guide. Change https://example.org/guide to https://example.org/manual and Old guide to New manual, then choose Apply.");
texObject("cite", "Change the citation after algebraic patterns",
  "Click Edit source for the citation after algebraic patterns. Change the key to turing1936 and choose Apply.");
texObject("ref", "Point a LaTeX reference to another equation",
  "Click Edit source for the reference after Equation. Change the label to eq:second and choose Apply.");

const move = group("move-typst");
move("lorem", "Move a generated phrase", "Open the generated phrase, choose Cut, then press Ctrl+V before end.");
move("equation", "Move a standalone equation", "Open the equation and choose Cut. After “Later.” press Enter, then Ctrl+V.");
for (const format of ["markdown", "latex", "html"]) {
  group("move-" + format)("equation", "Move a standalone equation",
    "Open the equation and choose Cut. After “Later.” press Enter, then Ctrl+V.");
}
move("clipboard-denied", "Keep a generated phrase when clipboard access is denied",
  "Deny clipboard writes, open the generated phrase and choose Cut. Check that the overlay reports the failure and the phrase stays in place.");

const parity = group("parity");
parity("code-lines", "Read a multiline code block",
  "Check that the code appears on separate lines, with two spaces before the second line and a blank line before the last line.");
parity("code-source", "Edit a multiline code block",
  "Open the source overlay for the code block. Change the second line's 2 to 9 and choose Apply. Check that indentation and line breaks remain.");
parity("heading", "Rename a numbered heading with accented text",
  "Replace “résumé” with “révisé” in the heading. Check that “Élan” and the number remain.");
parity("link-source", "Change the second identical link destination",
  "Open Edit source for the second of the two “Shared guide” links. Change its destination from https://example.org/guide to https://example.org/manual and choose Apply.");

const structure = group("structure");
structure("long-open", "Open a long document at the top",
  "Open the document in split view. Check that the first paragraph is visible in Visual and Preview without scrolling.");
structure("table-caption-cell", "Edit the second matching value in a captioned table",
  "Replace the South row's 124 with 302. Check that the North row, caption and neighboring paragraphs remain.");
structure("table-caption-text", "Rename the caption above or below the table",
  "Replace “area” with “region” in “Inventory by area.”. Check that the table cells and neighboring paragraphs remain.");
structure("typst-table-caption-source", "Rename a Typst table through its caption control",
  "Click Edit source on the caption. In the figure source, replace “Rankings” with “Final rankings” and choose Apply.");
structure("typst-chinese-heading", "Rename a Chinese heading",
  "Replace “环境” with “方法” in “实验环境”. Check that “一、” still appears before the heading in Visual and Preview.");

const recorded = group("recorded");
recorded("markdown-undo", "Undo and edit another paragraph",
  "Type X before the s in winds and undo. Then replace quiet with busy in the next paragraph.");
recorded("quarto-repeat", "Edit repeated words in two paragraphs",
  "Select the second Red backward and type Blue. Replace the first rose with tulip.");
recorded("latex-format", "Edit prose and format another paragraph",
  "Replace stays with folds. Select Beta backward and choose Bold.");
recorded("html-link", "Edit link source and neighboring prose",
  "Open the link source and change its destination from guide to manual. Apply, then replace old with new in the next paragraph.");
recorded("typst-marked-prose", "Type inside italics and continue in prose",
  "Type New after Be in italic Beta. Then replace stays with folds in the next paragraph.");
recorded("mixed-edit", "Format prose and retarget a link",
  "Select Beta and choose Bold. Replace again with today. Use the pencil beside guide to append /manual to the destination.");

const liveWorkflows = group("workflow");
liveWorkflows("11-collaboration", "Undo one collaborator's change",
  "Open the same document in two pages. Change tide to current in the first page and wind to pressure in the second. Undo in the first page and check that both pages keep pressure and restore tide.");
liveWorkflows("12-paste", "Paste and revise two paragraphs",
  "Select summary and paste “report follows.”, a blank line, “Waves fell.”, a blank line, and “Wind held steady. See”. Change fell to rose.");

const scienceWorkflows = group("workflow");
scienceWorkflows("05-figure", "Revise a figure and its caption",
  "Open the image source, increase its width, then reduce it. Check both panes after each resize and revise the caption.");
scienceWorkflows("06-bibliography", "Retarget a repeated citation and revise the surrounding prose",
  "Use Edit source to change only the second Lovelace citation to hopper1952. Replace “algebraic patterns” with “symbolic calculations”. Check that Preview shows both citations and bibliography entries.");
scienceWorkflows("09-front-matter", "Revise a title and abstract",
  "Replace “Learn LibrePaper” with “Explore LibrePaper” in the title while preserving any inline math. Replace “introduces” with “explains” in the abstract. Verify that the body stays intact.");

const objectWorkflows = group("workflow");
objectWorkflows("03-math", "Revise an equation and its explanation",
  "Open the second n equation and change it to k. Then replace estimate with interval in the surrounding prose.");
objectWorkflows("04-table", "Correct a count and update its region",
  "Replace the South count of 124 with 302. Use Shift+Tab to return to the region cell and prefix South with “Far ”.");
objectWorkflows("07-programmer", "Update a code example and its instructions",
  "Open the code block source and change the indented line’s 2 to 9. Then replace result with output below the block.");
objectWorkflows("10-multilingual", "Rename a Chinese heading and revise French prose",
  "Replace 环境 with 方法 in the heading. Then replace “le résumé” with “la synthèse” in the paragraph.");

const writerWorkflows = group("workflow");
writerWorkflows("01-writer", "Split, rejoin and revise a paragraph",
  "Press Enter before the second sentence. Press Backspace at the start of that sentence, insert a space at the join, then change fog to mist.");
writerWorkflows("02-formatting", "Add italics within bold and format a second paragraph",
  "Select Beta backward and choose Italic. In the next paragraph, replace summary with report, select report and choose Bold.");
writerWorkflows("08-architect", "Promote and rename a section",
  "Change Notes to Heading 1 and rename it Observations. In the appendix, replace measurements with trials. Check that the Observations body remains.");
writerWorkflows("13-breakage", "Recover an accidentally deleted paragraph",
  "Select the full pressure sentence and press Backspace. Undo the deletion, then replace morning with afternoon in the next paragraph.");

const journey = group("journey");
journey("field-log-correction", "Correct two field log entries",
  "Select the second “calm” backward and type “rough”. Verify the North entry still says “calm”. Change “recorded” to “reported” in the North entry.");
journey("publication-proof", "Revise a publication proof and undo a draft change",
  "Change Tuesday to Thursday. Wait just over a second, change “print” to “web” and undo once. Confirm Thursday remains and “print” is restored. Change “print” to “press”.");
journey("exhibition-label", "Revise an exhibition heading and label",
  "Change “Winter” to “Spring” in the gallery heading. In the text below, change “small” to “tidal”.");
journey("programme-emphasis", "Emphasize a programme word and amend the time",
  "Select “Opening” backward and press Ctrl+B. Replace “noon” with “dawn”. Check that “Opening” stays bold and the closing discussion paragraph stays intact.");
journey("extra-checklist-repeat", "Revise repeated checklist items",
  "Select “port” backward in the second item and change it to “starboard”. Change the first “Inspect” to “Confirm”. Place the caret before the period after “gauge”, press Delete, and type an exclamation mark.");
journey("extra-numbered-revision", "Revise a numbered launch procedure",
  "Insert “ twice” before the period in “Read gauge.” Select “tank”, press Right Arrow, and type “s”. Insert “both ” before “tanks”. Change “departure” above the list to “launch”.");
journey("extra-list-boundary", "Edit across the boundaries of a checklist",
  "At the end of “Check doors.”, press Shift+Left Arrow and type an exclamation mark. Change “Check” in the second item to “Test”. Insert “east ” before “room” in the paragraph below, then “west ” before “room” in the paragraph above.");
journey("extra-reverse-and-collapse", "Replace one selection and collapse another",
  "Select “wet” backward and type “clean”. Select “dry” backward and press Left Arrow to move to its start. Type “fresh ”.");
journey("extra-repeat-out-of-order", "Revise identical entries out of order",
  "Change “pending” in the fourth entry to “archived”. Select “pending” backward in the third entry and type “reviewed”. Change the first entry to “queued”. Verify the second still says “pending”.");
journey("extra-punctuation-repair", "Repair punctuation in two paragraphs",
  "Place the caret after the semicolon and press Backspace, then type a comma. Select “leave.” backward and type “depart!” Place the caret before the period after “boots”, press Shift+Right Arrow, and type a question mark.");
journey("extra-delete-to-shorter-name", "Shorten a recipient name and update a deadline",
  "Select “team B” backward, press Backspace, and type “crew”. Change the second “later” to “today”, then do the same in the first paragraph.");
journey("extra-cursor-around-comma", "Insert text at both ends of a selection",
  "Select “sugar”, press Right Arrow, and type a comma. Select “sugar” backward, press Left Arrow, and type “fine ”. Insert “sea ” before “salt”.");
journey("extra-distant-bookends", "Correct repeated readings far apart",
  "Scroll to the end and replace the final “low.” with “high.” Return to the start and change its “low” to “steady”. Scroll back to the end and use Shift+Left Arrow from after “high.” to replace the period with an exclamation mark.");
journey("extra-keyboard-paragraph-return", "Revise a paragraph and its closing punctuation",
  "Select “slowly” backward and type “gently”. Press Shift+Right Arrow and type an exclamation mark. Place the caret after “firmly”, press Delete, and type a question mark.");
journey("revise-sampling-count", "Correct a repeated sampling count",
  "Change the South row’s 124 to 138, leaving North at 124. Replace “Preliminary” above the table with “Confirmed”.");
journey("distinguish-matching-equations", "Distinguish two matching equations",
  "Open the second equation’s source, change n to k, and apply. Open the first equation’s source, change n to m, and apply. Change “formulas” to “variables” between the equations.");
journey("update-reference-destination", "Update the second reference link",
  "Open the second “Field notes” link’s source. Set the label to “Field guide” and the target to “https://example.org/current”, then apply. Replace “Compare” with “Consult” and check that Preview shows the new link.");
journey("cancel-link-draft", "Cancel a draft link change",
  "Open the second “Field notes” link’s source and change its target to “https://example.org/draft”. Choose Cancel. Change “Compare” to “Consult” and verify that both links still point to “https://example.org/archive”.");
journey("align-code-and-notation", "Align a code example and its notation",
  "Open the code block’s source, change 2 to 9 on the indented line, and apply. Change n to k in the equation’s source and apply. Change “sample count” to “group count” in the prose.");
journey("peer-corrects-second-station", "Correct two station reports across tabs",
  "Open the document in two tabs. In the second tab, change South’s “rain” to “snow” and confirm the edit appears in the first tab. In the first tab, change North’s “rain” to “fog” and confirm both edits appear in the second tab.");
journey("restore-reviewed-venue", "Undo and redo a venue correction",
  "Change “annex” to “auditorium”. Press Ctrl+Z and check that “annex” returns, then press Ctrl+Shift+Z and check that “auditorium” returns. Verify the opening time stays at noon.");
journey("paste-confirmed-inventory", "Replace a pasted inventory count",
  "Paste “five crates counted” over “pending”. Undo, then paste “six crates counted” over the restored “pending”. Change Friday to Monday in the review paragraph.");
journey("replicate-correction", "Correct the follow-up assay result",
  "Change the follow-up count from 124 to 302. Check both panes, then replace “Follow-up assay” with “Confirmatory assay”. Check both panes again and verify the baseline count stays at 124.");
journey("qualify-evidence", "Qualify a pilot result and clarify its evidence",
  "Change “establishes” to “suggests” and check both panes. Replace “one batch” with “independently prepared batches”. Check that both revisions appear in Visual and Preview.");
journey("analysis-amendment", "Amend the analysis plan",
  "Replace “arithmetic mean” with “sample median”. Rename “A small scientific example” to “Analysis and sensitivity checks”. Change “the standard error of a mean is” to “the standard error of the sample mean is”. Check each edit in both panes.");

const clipboard = group("journey-clipboard");
clipboard("google-docs", "Paste bold italic text from Google Docs", "Select “Replace this” and paste the Google Docs span for “Coastal survey”. Check both formats apply to the same text.");
clipboard("word", "Paste a formatted Word paragraph", "Select “Replace this” and paste the Word paragraph “Wind register”. Check its bold formatting.");
clipboard("link", "Paste a link", "Select “Replace this” and paste the “Field guide” link. Check its destination in Preview.");
clipboard("rtf-only", "Paste bold RTF with no plain text", "Select “Replace this” and paste the RTF for bold “Harbour”. Check its bold formatting.");
clipboard("rtf-fallback", "Use plain text when RTF is invalid", "Select “Replace this” and paste invalid RTF with “Harbour log” as its plain text alternative.");
clipboard("html-only", "Paste formatted HTML with no plain text", "Select “Replace this” and paste italic “Survey copy” as HTML. Check its italic formatting.");
clipboard("mismatched-text", "Use plain text when the clipboard formats disagree", "Select “Replace this” and paste HTML “Superseded” with plain text “Approved”. Check that “Approved” appears.");
clipboard("dangerous-html", "Paste text from unsafe HTML", "Select “Replace this” and paste “Safe label” from HTML containing a script and an unsafe link. Check that only the label appears.");
clipboard("hidden-content", "Keep visible formatting and drop hidden text", "Select “Replace this” and paste bold “Visible log” alongside hidden spans. Check that the visible text stays bold.");
clipboard("html-table", "Paste an HTML table", "Select “Replace this” and paste the two-row HTML table. Check the cell order.");
clipboard("tsv", "Paste tab-separated cells", "Select “Replace this” and paste the Area/Count and North/7 rows as tab-separated text. Check the cell order.");
clipboard("list", "Paste a bullet list", "Select “Replace this” and paste a list containing “Check tide” and “Log wind”. Check both items in Visual and Preview.");
clipboard("heading", "Paste a heading", "Select “Replace this” and paste “Survey notes” as a second-level heading. Check the heading in Preview.");
clipboard("undo-redo", "Undo and redo a rich paste", "Select “Replace this” backward and paste bold “Revised log”. Undo and check that the original text returns. Redo and check the bold text.");
clipboard("continue-typing", "Continue typing immediately after a rich paste", "Select “Replace this” and paste “Updated field log” with “field” bold. Type “ today.” without moving the caret.");
clipboard("plain-fallback", "Paste plain text with accented letters and emoji", "Select “Replace this” and paste “Résumé 🌊” as plain text.");
clipboard("captured-google-docs-chrome", "Paste a complete Google Docs application", "Select “Replace this” and paste the captured Tidewater grant application from Google Docs. Check the prose, bold claim, table, and surrounding paragraphs in both panes.");
clipboard("captured-libreoffice-writer", "Paste a complete LibreOffice Writer application", "Select “Replace this” and paste the captured Tidewater grant application from LibreOffice Writer. Check the prose, bold claim, table, and surrounding paragraphs in both panes.");
journey("clipboard-cross-format", "Paste bold text from a project in another format", "Select “bold” in the donor project's Visual editor and press Ctrl+C. Select “placeholder” in the destination project's Visual editor and press Ctrl+V. Verify the word is bold and the saved source uses the destination format.");
clipboard("inline", "Paste styled text inside a sentence", "Select “pending” in the report sentence and paste bold “verified”. Check that the surrounding words stay in the same paragraph.");
clipboard("plain-override", "Paste styled text as plain text", "Select “pending” in the report sentence and press Ctrl+Shift+V with bold “verified” on the clipboard. Check that the new word is plain.");
clipboard("blank-paragraph", "Paste styled text into a new paragraph", "Press Enter after “Report follows.” and paste bold “verified”. Check that it appears on its own between the report introduction and the archive.");
