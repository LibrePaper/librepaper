import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { UndoManager } from "loro-crdt";
import { ANCHORS_ORIGIN, createAnchor, resolveAnchors } from "../../src/lib/anchors.js";
import { createProjectSession } from "../../src/lib/project-session.js";

const protocol = "librepaper.room.v3";
const rules = { text_extensions: [".md"] };
const quote = "quoted passage";
const notes = `Other ${quote}.`;
const notesQuoteFrom = "Other ".length;
const encode = bytes => Buffer.from(bytes).toString("base64");
const vectorOf = session => encode(session.doc.oplogVersion().encode());
const sort = text => [...text].sort().join("");
const marker = round => String.fromCharCode(0xe000 + round);
const tag = (round, peer, edit) => String.fromCharCode(0xe010 + round * 32 + peer * 3 + edit);
const quoteTag = round => String.fromCharCode(0xe100 + round);

function random(seed) {
  let state = seed >>> 0;
  return size => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return Math.floor(state / 0x100000000 * size);
  };
}

function shuffle(items, seed) {
  const pick = random(seed);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = pick(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function plan(seed) {
  const pick = random(seed);
  const peers = 3 + pick(8);
  const rounds = 2 + pick(4);
  const pickQuote = random(seed ^ 0x9e3779b9);
  const quoteRound = 1 + pickQuote(rounds - 1);
  const operations = [];
  const network = [];
  for (let round = 0; round < rounds; round++) {
    const order = shuffle(Array.from({ length: peers }, (_, peer) => peer), pick(2 ** 32));
    network.push({
      offline: order.slice(0, 1 + pick(peers - 1)),
      salt: pick(2 ** 32),
    });
    for (const peer of order) {
      operations.push({ round, peer, kind: "replace" });
      operations.push({ round, peer, kind: pick(2) ? "insert" : "undo" });
    }
    operations.push({ round, peer: order[0], kind: "rename" });
    operations.push({ round, peer: order[1], kind: "anchor" });
    if (round === quoteRound) {
      operations.push({
        round, peer: order[pickQuote(peers)], kind: "quote-insert",
        offset: 1 + pickQuote(quote.length - 1),
      });
    }
  }
  return { peers, network, operations };
}

function endpoint(index) {
  const frames = [];
  let state;
  let online = true;
  const session = createProjectSession({
    presenceId: () => `campaign-${index}`,
    send: frame => {
      if (online && frame.type === "doc-update") frames.push(frame);
    },
    onState: next => { state = next; },
  });
  session.doc.setPeerId(index + 1);
  return {
    session,
    frames,
    pending: () => state.pending,
    disconnect() {
      online = false;
      session.disconnected();
    },
    async join(vector, base = "") {
      online = true;
      await session.start({ protocol, vector, durableVector: vector, base, updates: [] });
      assert.equal(session.joined, true, "peer joined the durable baseline");
    },
  };
}

const byAnchorId = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function anchorResults(session, fileId) {
  return resolveAnchors(session.doc, fileId).sort(byAnchorId);
}

function assertAnchorParity(session, files, checkpoint) {
  for (const fileId of files) {
    assert.ok(session.anchors.has(fileId), `anchor index retains the cached file\n${checkpoint}`);
    const { text, anchors } = session.anchors.get(fileId);
    assert.equal(text, session.textOf(fileId).toString(), `anchor index text matches the live file\n${checkpoint}`);
    assert.deepEqual([...anchors].sort(byAnchorId), anchorResults(session, fileId),
      `anchor index results match fresh resolution\n${checkpoint}`);
  }
}

function editText(session, fileId, from, to, insert) {
  session.anchors.apply([{ fileId, edits: [{ from, to, insert }] }], session.anchorMemory);
}

function anchorText(session, fileId, anchor, from, to) {
  const body = session.textOf(fileId).toString();
  assert.equal(createAnchor(session.doc, fileId, anchor, from, to, {
    exact: body.slice(from, to), prefix: body.slice(0, from), suffix: body.slice(to),
  }), true, "comment can attach to the existing passage");
  session.doc.commit({ origin: ANCHORS_ORIGIN });
  session.anchors.refresh([anchor]);
}

async function campaign({ peers, network, operations }) {
  const room = endpoint(peers);
  const clients = Array.from({ length: peers }, (_, index) => endpoint(index));
  const initial = network.map((_, round) => marker(round)).join("") + ` [${quote}]`;
  const removed = new Set();
  const inserted = [];
  const anchors = new Set();
  let path = "paper.md";
  let expectedQuote = quote;

  try {
    await room.join("");
    const id = room.session.addText(path, initial);
    const textId = room.session.textOf(id).id;
    const inactive = room.session.addText("notes.md", notes);
    const files = [id, inactive];
    for (const fileId of files) room.session.anchors.get(fileId);
    anchorText(room.session, inactive, "notes-comment", notesQuoteFrom, notesQuoteFrom + quote.length);
    assertAnchorParity(room.session, files, "room baseline");
    const base = encode(room.session.doc.export({ mode: "snapshot" }));
    await Promise.all(clients.map(client => client.join(vectorOf(room.session), base)));
    for (const [peer, { session }] of clients.entries()) {
      for (const fileId of files) session.anchors.get(fileId);
      assertAnchorParity(session, files, `peer ${peer} baseline`);
    }

    for (const [round, { offline, salt }] of network.entries()) {
      const previous = vectorOf(room.session);
      const priorBody = room.session.textOf(id).toString();
      const replacements = new Set();
      const prefixes = new Set();
      let insideQuote;
      const authoredPaths = new Set();
      const authors = new Set();
      // inFile publishes presence. Both files use document edit paths
      // throughout the campaign because there is no mounted editor.
      for (const [peer, { session }] of clients.entries()) {
        session.inFile((peer + round) % 2 ? inactive : id);
        assertAnchorParity(session, files, `peer ${peer} file switch in round ${round}`);
      }
      for (const peer of offline) clients[peer].disconnect();

      for (const { peer, kind, offset, competing } of operations.filter(operation => operation.round === round)) {
        authors.add(peer);
        const { session } = clients[peer];
        const text = session.textOf(id);
        if (kind === "replace") {
          const at = text.toString().indexOf(marker(round));
          assert.ok(at >= 0, "concurrent replacement still sees its baseline character");
          editText(session, id, at, at + 1, tag(round, peer, 0));
          removed.add(marker(round));
          inserted.push(tag(round, peer, 0));
          replacements.add(tag(round, peer, 0));
        } else if (kind === "insert") {
          editText(session, id, 0, 0, tag(round, peer, 1));
          inserted.push(tag(round, peer, 1));
          prefixes.add(tag(round, peer, 1));
        } else if (kind === "undo") {
          const undo = new UndoManager(session.doc, { mergeInterval: 0, excludeOriginPrefixes: [ANCHORS_ORIGIN] });
          const offscreen = (peer + round) % 2 ? id : inactive;
          const readOffscreen = () => session.textOf(offscreen).toString();
          const replacement = tag(round, peer, 0);
          const expectedPaper = replacements.has(replacement) ? priorBody.replace(marker(round), replacement) : priorBody;
          const before = offscreen === inactive ? notes : expectedPaper;
          assert.equal(readOffscreen(), before, "offscreen text matches the expected state before editing");
          const insertion = tag(round, peer, 2);
          const withInsertion = insertion + before;
          try {
            editText(session, offscreen, 0, 0, insertion);
            assert.equal(readOffscreen(), withInsertion, "offscreen insertion changes only the intended prefix");
            assertAnchorParity(session, files, `peer ${peer} undo setup in round ${round}`);
            assert.equal(undo.undo(), true, "local insertion can be undone");
            assert.equal(readOffscreen(), before, "undo restores exact offscreen text");
            assertAnchorParity(session, files, `peer ${peer} after undo in round ${round}`);
            assert.equal(undo.redo(), true, "local insertion can be redone");
            assert.equal(readOffscreen(), withInsertion, "redo restores the same offscreen insertion");
            assertAnchorParity(session, files, `peer ${peer} after redo in round ${round}`);
            assert.equal(undo.undo(), true, "local insertion can be undone again");
            assert.equal(readOffscreen(), before, "second undo restores exact offscreen text");
            session.doc.commit();
          } finally {
            undo.free();
          }
        } else if (kind === "rename") {
          const renamedPath = competing ? `competing-${round}.md` : `paper-${round}.md`;
          const entry = session.list().find(file => file.id === id);
          session.relocate([entry], renamedPath, rules, true);
          assert.equal(session.list().find(file => file.id === id)?.path, renamedPath, "each author sees its own rename before delivery");
          authoredPaths.add(renamedPath);
        } else if (kind === "anchor") {
          const body = text.toString();
          const from = body.indexOf(expectedQuote);
          assert.ok(from >= 0, "comment author sees the expected passage");
          const to = from + expectedQuote.length;
          const anchor = `comment-${round}`;
          anchorText(session, id, anchor, from, to);
          anchors.add(anchor);
        } else if (kind === "quote-insert") {
          const from = text.toString().indexOf(expectedQuote);
          assert.ok(from >= 0, "insertion author sees the expected passage");
          insideQuote = quoteTag(round);
          editText(session, id, from + offset, from + offset, insideQuote);
          inserted.push(insideQuote);
          expectedQuote = expectedQuote.slice(0, offset) + insideQuote + expectedQuote.slice(offset);
        }
        assertAnchorParity(session, files, `peer ${peer} after ${kind} in round ${round}`);
      }

      // Offline outbound frames were dropped. Rejoining the old server head
      // should send a catch-up through the same transport as live edits.
      await Promise.all(offline.map(async peer => {
        await clients[peer].join(previous);
        assertAnchorParity(clients[peer].session, files, `peer ${peer} rejoin in round ${round}`);
      }));
      for (const peer of authors) {
        assert.ok(clients[peer].pending() > 0, "author has pending durability before transport acknowledgement");
      }
      const authored = clients.map(({ session }) => session.doc.oplogVersion());
      const frames = clients.flatMap((client, peer) =>
        client.frames.splice(0).map(frame => ({ peer, ...frame })));
      const delayed = [...frames, ...frames.filter((_, index) => index % 3 === 0)];
      const delivery = shuffle(delayed, salt);
      for (const [index, frame] of delivery.entries()) {
        room.session.apply(frame.update);
        assertAnchorParity(room.session, files, `room import ${index} in round ${round}`);
        const client = clients[frame.peer];
        const pending = client.pending();
        client.session.acknowledge(frame.seq);
        assert.equal(client.pending(), pending, "transport acknowledgement preserves pending durability");
      }

      const head = room.session.doc.oplogVersion();
      const durable = encode(head.encode());
      const body = room.session.textOf(id).toString();
      const surviving = [...initial].filter(char => !removed.has(char));
      const expected = surviving.concat(inserted);
      assert.equal(sort(body), sort(expected), "room preserves exactly the independently accounted characters");
      const newCharacters = new Set(inserted);
      assert.equal([...body].filter(char => !newCharacters.has(char)).join(""), surviving.join(""),
        "unmodified characters retain their baseline order");
      assert.ok(body.endsWith(` [${expectedQuote}]`), "the suffix preserves the passage with the planned insertion");
      const target = marker(round);
      const priorSurvivors = replacements.size ? priorBody.replace(target, "") : priorBody;
      assert.equal([...body].filter(char => !replacements.has(char) && !prefixes.has(char) && char !== insideQuote).join(""),
        priorSurvivors, "new edits preserve the order of all surviving prior content");
      if (replacements.size) {
        const at = priorBody.indexOf(target);
        const left = at === 0 ? -1 : body.indexOf(priorBody[at - 1]);
        const right = body.indexOf(priorBody[at + 1]);
        for (const replacement of replacements) {
          const index = body.indexOf(replacement);
          assert.ok(left < index && index < right, "replacement stays between its surviving neighbors");
        }
      }
      const firstPrior = body.indexOf(priorSurvivors[0]);
      for (const prefix of prefixes) {
        assert.ok(body.indexOf(prefix) < firstPrior, "prefix insertion precedes all surviving prior content");
      }
      for (const version of authored) {
        assert.ok([0, 1].includes(head.compare(version)), "room covers every authored operation");
      }

      const roomPaths = new Map(room.session.list().map(file => [file.id, file.path]));
      if (authoredPaths.size === 1) {
        [path] = authoredPaths;
      } else if (authoredPaths.size > 1) {
        path = roomPaths.get(id);
        assert.ok(authoredPaths.has(path), "one of the authored paths wins for the original file");
      }
      assert.deepEqual(roomPaths, new Map([[id, path], [inactive, "notes.md"]]),
        "the room keeps exactly one path for each original file");
      const liveHead = room.session.doc.version();
      const roomAnchors = files.map(fileId => anchorResults(room.session, fileId));
      assert.equal(room.session.textOf(inactive).toString(), notes, "temporary edits leave notes unchanged");
      const [noteAnchor] = roomAnchors[1];
      assert.equal(roomAnchors[1].length, 1, "notes retain their original anchor");
      assert.equal(noteAnchor.id, "notes-comment");
      assert.equal(noteAnchor.detached, false, "notes anchor stays attached");
      assert.deepEqual([noteAnchor.from, noteAnchor.to], [notesQuoteFrom, notesQuoteFrom + quote.length]);
      assert.equal(notes.slice(noteAnchor.from, noteAnchor.to), quote, "notes anchor still owns its original passage");
      for (const [peer, client] of clients.entries()) {
        const { session } = client;
        const incoming = peer === 0 ? delivery : peer === 1 ? [...delivery].reverse() : shuffle(delayed, salt ^ (peer + 1));
        for (const [index, frame] of incoming.entries()) {
          session.apply(frame.update);
          assertAnchorParity(session, files, `peer ${peer} import ${index} in round ${round}`);
        }
        assert.equal(session.doc.oplogVersion().compare(head), 0, "peer reaches the durable room vector");
        assert.equal(session.doc.version().compare(liveHead), 0, "peer reaches the room's live document vector");
        for (const [index, fileId] of files.entries()) {
          assert.equal(session.textOf(fileId).toString(), room.session.textOf(fileId).toString(), "peer converges on exact room text order");
          assert.deepEqual(anchorResults(session, fileId), roomAnchors[index], "peer converges on exact room anchor results");
        }
        assert.deepEqual(new Map(session.list().map(file => [file.id, file.path])),
          new Map([[id, path], [inactive, "notes.md"]]), "rename preserves file identity");
        assert.equal(session.textOf(id).id, textId, "rename preserves text container identity");
        const resolved = anchorResults(session, id);
        assert.deepEqual(resolved.map(anchor => anchor.id).sort(), [...anchors].sort(), "comment anchors converge");
        for (const anchor of resolved) {
          assert.equal(anchor.detached, false, "comment remains attached");
          assert.equal(body.slice(anchor.from, anchor.to), expectedQuote, "comment follows the edited passage");
        }
        session.durable(durable);
        session.durable(previous);
        assert.equal(client.pending(), 0, "delayed older durable vector preserves save coverage");
      }
    }
  } finally {
    for (const { session } of [...clients, room]) session.leave();
  }
}

async function minimize(schedule, failure) {
  let operations = schedule.operations;
  for (let size = Math.ceil(operations.length / 2); size > 0; size = Math.floor(size / 2)) {
    for (let from = 0; from < operations.length;) {
      await setImmediate();
      const candidate = [...operations.slice(0, from), ...operations.slice(from + size)];
      try {
        await campaign({ ...schedule, operations: candidate });
      } catch (error) {
        if (error.name === failure.name && error.message.split("\n", 1)[0] === failure.message.split("\n", 1)[0]) {
          operations = candidate;
          from = 0;
          continue;
        }
      }
      from += size;
    }
  }
  return { ...schedule, operations };
}

function* campaignSeeds(defaultCount, defaultSeeds) {
  const first = Number(process.env.CAMPAIGN_SEED ?? 1);
  const count = Number(process.env.CAMPAIGN_COUNT ?? (process.env.CAMPAIGN_SEED === undefined ? defaultCount : 1));
  assert.ok(Number.isInteger(first) && first >= 0 && first < 2 ** 32, "CAMPAIGN_SEED is a uint32");
  assert.ok(Number.isSafeInteger(count) && count > 0, "CAMPAIGN_COUNT is a positive integer");
  if (defaultSeeds && process.env.CAMPAIGN_SEED === undefined && process.env.CAMPAIGN_COUNT === undefined) {
    for (const [index, seed] of defaultSeeds.entries()) yield { seed, index, count };
    return;
  }

  for (let index = 0; index < count; index++) {
    const seed = (first + Math.imul(index, 0x9e3779b9)) >>> 0;
    yield { seed, index, count };
  }
}

test("seeded collaboration survives concurrent editing and delayed room delivery", async () => {
  for (const { seed, index, count } of campaignSeeds(8)) {
    const replay = process.env.CAMPAIGN_SCHEDULE;
    const schedule = replay ? JSON.parse(replay) : plan(seed);
    try {
      await campaign(schedule);
    } catch (error) {
      const reduced = replay ? schedule : await minimize(schedule, error);
      const command = "node --experimental-transform-types --import ./tests/helpers/ts-resolve.mjs --test tests/unit/collaboration-campaign.mjs";
      throw new Error([
        error.message,
        `Seed replay from web/: CAMPAIGN_SEED=${seed} ${command}`,
        `Reduced schedule replay: CAMPAIGN_SCHEDULE='${JSON.stringify(reduced)}' CAMPAIGN_SEED=${seed} ${command}`,
      ].join("\n"), { cause: error });
    }
    if (replay) break;
    const completed = index + 1;
    if (completed % 100 === 0) {
      process.stderr.write(`Collaboration campaign completed ${completed}/${count} scenarios\n`);
    }
    // Give the runtime a turn to finalize WASM handles from closed sessions.
    if (completed % 10 === 0 && completed < count) await setImmediate();
  }
});

test("seeded concurrent renames converge on one authored path for the same file", async () => {
  const schedule = plan(24);
  const renameIndex = schedule.operations.findIndex(operation => operation.kind === "rename");
  const { round, peer: author } = schedule.operations[renameIndex];
  const peer = (author + 1) % schedule.peers;
  schedule.operations.splice(renameIndex + 1, 0, { round, peer, kind: "rename", competing: true });
  await campaign(schedule);
});

async function projectIntent(seed) {
  const room = endpoint(3);
  const clients = [endpoint(0), endpoint(1), endpoint(2)];
  const fresh = endpoint(4);
  const pick = random(seed);
  const salt = () => pick(2 ** 32);
  const [directory, offline, online] = shuffle(clients, salt());
  const suffix = ` [${seed.toString(16)}]`;
  const renamedPath = `draft-${seed.toString(16)}.md`;
  const expected = new Map();

  function add(path, body) {
    const id = room.session.addText(path, body);
    expected.set(id, { path, body, container: room.session.textOf(id).id });
    return id;
  }

  function assertProject(session, checkpoint) {
    assert.deepEqual(
      new Map(session.list().map(file => [file.id, file.path])),
      new Map([...expected].map(([id, file]) => [id, file.path])),
      `${checkpoint}: visible file identities and paths`,
    );
    for (const [id, { path, body, container }] of expected) {
      const text = session.textOf(id);
      assert.equal(text.id, container, `${checkpoint}: ${path} keeps its text container`);
      assert.equal(text.toString(), body, `${checkpoint}: exact text for ${path}`);
    }
  }

  function deliver(checkpoint) {
    const authored = clients.map(({ session }) => session.doc.oplogVersion());
    const frames = clients.flatMap(client => client.frames.splice(0).map(frame => ({ client, frame })));
    const deliveries = [...frames, ...frames.filter((_, index) => index % 3 === 0)];
    for (const { client, frame } of shuffle(deliveries, salt())) {
      room.session.apply(frame.update);
      client.session.acknowledge(frame.seq);
    }
    const head = room.session.doc.oplogVersion();
    for (const version of authored) {
      assert.ok([0, 1].includes(head.compare(version)), `${checkpoint}: room covers local work`);
    }
    assertProject(room.session, `${checkpoint}, room`);
    for (const [index, client] of clients.entries()) {
      for (const { frame } of shuffle(deliveries, salt())) client.session.apply(frame.update);
      assert.equal(client.session.doc.oplogVersion().compare(head), 0, `${checkpoint}: equal operation vectors`);
      assertProject(client.session, `${checkpoint}, peer ${index}`);
      client.session.durable(encode(head.encode()));
      assert.equal(client.pending(), 0, `${checkpoint}: durable work clears pending edits`);
    }
  }

  try {
    await room.join("");
    const paper = add("paper.md", "Draft");
    const notesId = add("notes.md", "Notes");
    const obsolete = add("obsolete.md", "Old");
    const base = encode(room.session.doc.export({ mode: "snapshot" }));
    const initialVector = vectorOf(room.session);
    await Promise.all(clients.map(client => client.join(initialVector, base)));

    offline.disconnect();
    const actions = [
      () => {
        const entry = directory.session.list().find(file => file.id === paper);
        directory.session.relocate([entry], renamedPath, rules, true);
        directory.session.removeFile(obsolete);
      },
      () => {
        editText(offline.session, paper, 5, 5, suffix);
        editText(offline.session, obsolete, 3, 3, suffix);
      },
      () => editText(online.session, paper, 0, 0, "Online "),
    ];
    for (const act of shuffle(actions, salt())) act();
    expected.get(paper).path = renamedPath;
    expected.get(paper).body = `Online Draft${suffix}`;
    expected.delete(obsolete);

    // Rejoin at the baseline and recover the dropped outbound work through catch-up.
    await offline.join(initialVector);
    deliver("rename, deletion and offline edits");
    for (const { session } of [...clients, room]) {
      assert.equal(session.textOf(obsolete), null, "offline editing does not restore the deleted file");
    }

    const undo = new UndoManager(directory.session.doc, {
      mergeInterval: 0,
      excludeOriginPrefixes: [ANCHORS_ORIGIN],
    });
    try {
      directory.session.anchors.apply([
        { fileId: paper, edits: [{ from: 0, to: 0, insert: "Local " }] },
        { fileId: notesId, edits: [{ from: 0, to: 0, insert: "Local " }] },
      ], directory.session.anchorMemory);
      editText(online.session, notesId, 5, 5, suffix);
      expected.get(paper).body = `Local Online Draft${suffix}`;
      expected.get(notesId).body = `Local Notes${suffix}`;
      deliver("local multi-file edit and remote edit");

      assert.equal(undo.undo(), true, "one undo reverses the local edit across both files");
      directory.session.doc.commit();
      expected.get(paper).body = `Online Draft${suffix}`;
      expected.get(notesId).body = `Notes${suffix}`;
      deliver("multi-file undo preserves remote work");
    } finally {
      undo.free();
    }

    const durable = vectorOf(room.session);
    await fresh.join(durable, encode(room.session.doc.export({ mode: "snapshot" })));
    assert.equal(fresh.session.doc.oplogVersion().compare(room.session.doc.oplogVersion()), 0,
      "fresh replica reaches the persisted vector");
    assertProject(fresh.session, "fresh replica from persisted snapshot");
  } finally {
    for (const { session } of [...clients, room, fresh]) session.leave();
  }
}

test("seeded project intents survive reconnect, concurrent directory edits, and undo", async () => {
  const defaults = [1, 24, 0x9e3779b9, 0xffffffff];
  for (const { seed, index, count } of campaignSeeds(defaults.length, defaults)) {
    try {
      await projectIntent(seed);
    } catch (error) {
      const command = "node --experimental-transform-types --import ./tests/helpers/ts-resolve.mjs --test --test-name-pattern='seeded project intents' tests/unit/collaboration-campaign.mjs";
      throw new Error(`${error.message}\nSeed replay from web/: CAMPAIGN_SEED=${seed} ${command}`, { cause: error });
    }
    if ((index + 1) % 10 === 0 && index + 1 < count) await setImmediate();
  }
});
