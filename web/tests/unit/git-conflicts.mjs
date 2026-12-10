import test from "node:test";
import assert from "node:assert/strict";
import { parseConflicts, resolveBlock } from "../../src/lib/git-conflicts.js";

test("a two-way block", () => {
  const text = "a\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> feature\nz\n";
  const [b, ...rest] = parseConflicts(text);
  assert.equal(rest.length, 0);
  assert.equal(b.current, "mine\n");
  assert.equal(b.incoming, "theirs\n");
  assert.equal(b.base, null);
  assert.equal(text.slice(b.from, b.to), "<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> feature\n");
  assert.equal(resolveBlock(b, "current"), "mine\n");
  assert.equal(resolveBlock(b, "incoming"), "theirs\n");
  assert.equal(resolveBlock(b, "both"), "mine\ntheirs\n");
});

test("a diff3 block carries its base", () => {
  const text = "<<<<<<< HEAD\nmine\n||||||| base\nold\n=======\ntheirs\n>>>>>>> f\n";
  const [b] = parseConflicts(text);
  assert.equal(b.current, "mine\n");
  assert.equal(b.base, "old\n");
  assert.equal(b.incoming, "theirs\n");
  assert.equal(b.from, 0);
  assert.equal(b.to, text.length);
});

test("several blocks, and plain text without any", () => {
  assert.deepEqual(parseConflicts("nothing\nhere\n"), []);
  const text = "<<<<<<< a\n1\n=======\n2\n>>>>>>> b\nmid\n<<<<<<< a\n3\n=======\n4\n>>>>>>> b\n";
  const blocks = parseConflicts(text);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[1].current, "3\n");
  assert.equal(text.slice(blocks[0].to, blocks[1].from), "mid\n");
});

test("CRLF line endings stay in the sections", () => {
  const text = "<<<<<<< a\r\nmine\r\n=======\r\ntheirs\r\n>>>>>>> b\r\nend\r\n";
  const [b] = parseConflicts(text);
  assert.equal(b.current, "mine\r\n");
  assert.equal(b.incoming, "theirs\r\n");
  assert.equal(text.slice(b.to), "end\r\n");
  assert.equal(resolveBlock(b, "both"), "mine\r\ntheirs\r\n");
});

test("a block at the end of the file without a trailing newline", () => {
  const text = "x\n<<<<<<< a\nmine\n=======\ntheirs\n>>>>>>> b";
  const [b] = parseConflicts(text);
  assert.equal(b.to, text.length);
  assert.equal(b.incoming, "theirs\n");
});

test("an unterminated block is not a conflict", () => {
  assert.deepEqual(parseConflicts("<<<<<<< a\nmine\n=======\ntheirs\n"), []);
});
