import assert from "node:assert/strict";
import { test } from "node:test";
import { UndoManager } from "loro-crdt";
import { createAnchor, resolveAnchors } from "../../src/lib/anchors.js";
import { createProjectSession } from "../../src/lib/project-session.js";

const protocol = "librepaper.room.v3";
const quote = "quoted passage";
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
    const base = encode(room.session.doc.export({ mode: "snapshot" }));
    await Promise.all(clients.map(client => client.join(vectorOf(room.session), base)));

    for (const [round, { offline, salt }] of network.entries()) {
      const previous = vectorOf(room.session);
      const priorBody = room.session.textOf(id).toString();
      const replacements = new Set();
      const prefixes = new Set();
      let insideQuote;
      const authors = new Set();
      for (const peer of offline) clients[peer].disconnect();

      for (const { peer, kind, offset } of operations.filter(operation => operation.round === round)) {
        authors.add(peer);
        const { session } = clients[peer];
        const text = session.textOf(id);
        if (kind === "replace") {
          const at = text.toString().indexOf(marker(round));
          assert.ok(at >= 0, "concurrent replacement still sees its baseline character");
          text.splice(at, 1, tag(round, peer, 0));
          session.doc.commit();
          removed.add(marker(round));
          inserted.push(tag(round, peer, 0));
          replacements.add(tag(round, peer, 0));
        } else if (kind === "insert") {
          text.insert(0, tag(round, peer, 1));
          session.doc.commit();
          inserted.push(tag(round, peer, 1));
          prefixes.add(tag(round, peer, 1));
        } else if (kind === "undo") {
          const undo = new UndoManager(session.doc, { mergeInterval: 0 });
          try {
            text.insert(0, tag(round, peer, 2));
            session.doc.commit();
            assert.equal(undo.undo(), true, "local insertion can be undone");
            session.doc.commit();
          } finally {
            undo.free();
          }
        } else if (kind === "rename") {
          path = `paper-${round}.md`;
          session.renameFile(id, path, "text");
        } else if (kind === "anchor") {
          const body = text.toString();
          const from = body.indexOf(expectedQuote);
          assert.ok(from >= 0, "comment author sees the expected passage");
          const to = from + expectedQuote.length;
          const anchor = `comment-${round}`;
          assert.equal(createAnchor(session.doc, id, anchor, from, to, {
            exact: expectedQuote, prefix: body.slice(0, from), suffix: body.slice(to),
          }), true, "comment can attach to the existing passage");
          session.doc.commit();
          anchors.add(anchor);
        } else if (kind === "quote-insert") {
          const from = text.toString().indexOf(expectedQuote);
          assert.ok(from >= 0, "insertion author sees the expected passage");
          insideQuote = quoteTag(round);
          text.insert(from + offset, insideQuote);
          session.doc.commit();
          inserted.push(insideQuote);
          expectedQuote = expectedQuote.slice(0, offset) + insideQuote + expectedQuote.slice(offset);
        }
      }

      // Offline outbound frames were dropped. Rejoining the old server head
      // should send a catch-up through the same transport as live edits.
      await Promise.all(offline.map(peer => clients[peer].join(previous)));
      for (const peer of authors) {
        assert.ok(clients[peer].pending() > 0, "author has pending durability before transport acknowledgement");
      }
      const authored = clients.map(({ session }) => session.doc.oplogVersion());
      const frames = clients.flatMap((client, peer) =>
        client.frames.splice(0).map(frame => ({ peer, ...frame })));
      const delayed = [...frames, ...frames.filter((_, index) => index % 3 === 0)];
      for (const frame of shuffle(delayed, salt)) {
        room.session.apply(frame.update);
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

      for (const [peer, client] of clients.entries()) {
        const { session } = client;
        for (const frame of shuffle(delayed, salt ^ (peer + 1))) session.apply(frame.update);
        assert.equal(session.doc.oplogVersion().compare(head), 0, "peer reaches the durable room vector");
        assert.equal(session.textOf(id).toString(), body, "peer converges on exact room text order");
        assert.deepEqual(session.list().map(file => [file.id, file.path]), [[id, path]], "rename preserves file identity");
        assert.equal(session.textOf(id).id, textId, "rename preserves text container identity");
        const resolved = resolveAnchors(session.doc, id);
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

test("seeded collaboration survives concurrent editing and delayed room delivery", async () => {
  const first = Number(process.env.CAMPAIGN_SEED ?? 1);
  const count = Number(process.env.CAMPAIGN_COUNT ?? (process.env.CAMPAIGN_SEED ? 1 : 8));
  assert.ok(Number.isInteger(first) && first >= 0 && first < 2 ** 32, "CAMPAIGN_SEED is a uint32");
  assert.ok(Number.isSafeInteger(count) && count > 0, "CAMPAIGN_COUNT is a positive integer");

  for (let index = 0; index < count; index++) {
    const seed = (first + Math.imul(index, 0x9e3779b9)) >>> 0;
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
  }
});
