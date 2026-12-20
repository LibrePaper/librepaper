// Placing comments on the page, and taking the server's word for where their
// passages are in the source.
//
// Two different jobs, and the split between them is the point. `anchorOne`
// matches a rendered quotation against rendered text, which is display and
// may be wrong without anything being lost. `placeSources` does no matching
// at all: the server resolved every comment against the document's own
// history, and this only turns the file id in that answer into a path.

import { anchorOne, placeSources, shownSelector } from "../../src/lib/anchor.js";

let failures = 0;
function check(what, condition) {
  if (condition) return;
  failures += 1;
  console.error(`anchor: ${what}`);
}

const source = (path, exact, extra = {}) => ({ path, exact, prefix: "", suffix: "", position: null, ...extra });

// Every annotation is about words somebody selected, so a selector with none
// is not a place in the document -- it is nothing to look for.
{
  check("a selector with no words anchors nowhere",
    anchorOne("before after", source("chapter.typ", "")) === null);
}

/* -------------------------------------------------------------- placeSources */

{
  const paths = new Map([["file-1", "chapter.typ"]]);
  const session = { pathOf: (id) => paths.get(id) };
  const sourceText = (status, range) => ({
    original_anchor: { kind: "source_text", checkpoint_id: "abc", target: { file_id: "file-1", exact: "the passage" } },
    attachment: { status, resolved_range_utf16: range },
  });
  const comments = [
    sourceText("exact", [7, 18]),
    sourceText("modified", [9, 21]),
    sourceText("deleted", null),
    sourceText("ambiguous", [7, 18]),
    { original_anchor: { kind: "document", checkpoint_id: "abc" } },
  ];
  const { anchored, orphaned } = placeSources(session, comments);
  check("a passage the server placed is placed here", anchored === 2);
  check("and it is placed exactly where the server said", comments[0].sourceStart === 7 && comments[0].sourceEnd === 18);
  check("an edited passage is still placed", comments[1].sourceStart === 9);
  check("a deleted passage is not placed anywhere", comments[2].sourceStart === null);
  check("an ambiguous passage is not placed either", comments[3].sourceStart === null);
  check("both unplaced passages are counted as such", orphaned === 2);
  check("a comment on the document as a whole has no passage to place", comments[4].sourceStart === null);
}

{
  // A file id this browser does not know -- the document has moved on, or
  // this is a reader who was never sent the source -- places nothing rather
  // than placing it at an offset into some other file.
  const comments = [{
    original_anchor: { kind: "source_text", checkpoint_id: "abc", target: { file_id: "file-gone", exact: "x" } },
    attachment: { status: "exact", resolved_range_utf16: [0, 1] },
  }];
  placeSources({ pathOf: () => "" }, comments);
  check("an unknown file id places nothing", comments[0].sourcePath === null);
  placeSources(null, comments);
  check("a sessionless reader has no live source placement", comments[0].sourcePath === null && comments[0].sourceStart === null);
}

{
  const session = {
    paths: new Map([["first", "one.md"], ["second", "one.md"]]),
    pathOf: (id) => id === "second" ? "one (2).md" : "one.md",
  };
  const comments = [{
    original_anchor: { kind: "source_text", target: { file_id: "first", exact: "x" } },
    attachment: { status: "exact", resolved_file_id: "second", resolved_range_utf16: [4, 5] },
  }];
  const { anchored } = placeSources(session, comments);
  check("a moved passage follows the projected path of its current file",
    anchored === 1 && comments[0].sourcePath === "one (2).md" && comments[0].sourceStart === 4 && comments[0].sourceEnd === 5);
}

/* ------------------------------------------------------------ shownSelector */

{
  const shown = shownSelector({
    presentation: {
      rendered_exact: "the passage",
      rendered_prefix: "before ",
      rendered_suffix: " after",
      rendered_position_utf16: 7,
    },
  });
  check("the display selector is the rendered quotation", shown.exact === "the passage" && shown.prefix === "before ");
  check("the recorded position comes with it, to break ties between repeats",
    shown.position === 7);
  const bare = shownSelector({});
  check("a comment with no presentation at all selects nothing",
    bare.exact === "" && bare.position === null);

  // An agent quotes the source, not the page: only a browser holds the
  // rendered page. Its passage is usually on the page all the same, so the
  // source quotation is the display fallback rather than badging a visible
  // passage as missing from the page.
  const fromAgent = shownSelector({
    original_anchor: { kind: "source_text", target: { exact: "keeps prose", prefix: "Markdown ", suffix: " close" } },
  });
  check("an agent comment falls back to the source quotation",
    fromAgent.exact === "keeps prose" && fromAgent.prefix === "Markdown ");
  check("the fallback claims no recorded page position",
    fromAgent.position === null);

  // The page always wins where it was recorded: the fallback is only for a
  // comment that never had one.
  const both = shownSelector({
    presentation: { rendered_exact: "on the page" },
    original_anchor: { kind: "source_text", target: { exact: "in the source" } },
  });
  check("a recorded page quotation is preferred over the source",
    both.exact === "on the page");
}

{
  const oldBundle = { exact: "passage", position: 0, requireUnique: true };
  check("old-bundle positions cannot break an ambiguous quote tie",
    anchorOne("passage and passage", oldBundle) === null);
  check("an old bundle follows a uniquely moved quote",
    anchorOne("new introduction passage", oldBundle)?.start === 17);
  check("distinct rendered context can select a repeated old-bundle quote",
    anchorOne("left passage right; other passage end", { ...oldBundle, prefix: "other ", suffix: " end" })?.start === 26);
  check("a missing old-bundle quote remains unmatched",
    anchorOne("a replacement paragraph", oldBundle) === null);
}

{
  // Many occurrences of a short quote, each with its own context. The one
  // whose prefix and suffix match the recorded context wins, wherever it sits
  // among the others. This pins the placement once the prefix is reversed
  // only once for all candidates.
  const others = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet"];
  const text = `${others.map((word) => `${word} passage tail`).join("; ")}; target passage end`;
  const selector = { exact: "passage", prefix: "target ", suffix: " end", position: null };
  check("many occurrences of a short quote: context picks the one that matches",
    anchorOne(text, selector)?.start === text.indexOf("target passage") + "target ".length);
}

if (failures) process.exit(1);
console.log("anchor: rendered quotations are matched, source ranges are taken as given");
