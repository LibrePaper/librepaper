// What a check says would move, in the panel's two-party terms.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gitMoves } from "../../src/lib/reader/git-moves.js";

const file = (path, change = "modified") => ({ path, change });

test("no check is not known and moves nothing", () => {
  assert.deepEqual(gitMoves(null, false), { known: false, incoming: [], outgoing: [] });
  assert.deepEqual(gitMoves(null, true), { known: false, incoming: [], outgoing: [] });
});

test("a local repository ignores origin", () => {
  const check = {
    project: { files: [file("a.tex")] },
    branch: { files: [file("b.tex", "added")] },
    origin: { incoming_files: [file("c.tex")], outgoing_files: [file("d.tex")] },
  };
  assert.deepEqual(gitMoves(check, true), {
    known: true,
    incoming: [file("b.tex", "added")],
    outgoing: [file("a.tex")],
  });
});

test("a remote unions the branch and origin, and keeps the first entry for a path", () => {
  const check = {
    project: { files: [file("a.tex", "modified"), file("shared.tex", "modified")] },
    branch: { files: [file("b.tex", "added"), file("shared.tex", "deleted")] },
    origin: {
      upstream: true,
      incoming_files: [file("b.tex", "modified"), file("c.tex", "added")],
      outgoing_files: [file("d.tex", "added")],
    },
  };
  assert.deepEqual(gitMoves(check, false), {
    known: true,
    incoming: [file("b.tex", "added"), file("shared.tex", "deleted"), file("c.tex", "added")],
    outgoing: [file("a.tex", "modified"), file("shared.tex", "modified"), file("d.tex", "added")],
  });
});

test("missing lists count as empty", () => {
  assert.deepEqual(gitMoves({ project: {}, branch: null, origin: { upstream: false } }, false), {
    known: true,
    incoming: [],
    outgoing: [],
  });
});

test("an origin that failed to answer is ignored", () => {
  const check = {
    project: { files: [file("a.tex")] },
    branch: { files: [file("b.tex")] },
    origin: { error: "the remote did not answer", incoming_files: [file("c.tex")], outgoing_files: [file("d.tex")] },
  };
  assert.deepEqual(gitMoves(check, false), { known: true, incoming: [file("b.tex")], outgoing: [file("a.tex")] });
});

test("a first sync is not known, though its files are listed", () => {
  const check = { first_sync: { preview: null, branches: ["main"], branch: "main" }, project: { files: [file("a.tex")] }, branch: { files: [] } };
  assert.equal(gitMoves(check, false).known, false);
});
