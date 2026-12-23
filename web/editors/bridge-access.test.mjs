import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Someone who stops being an editor while their socket is down must not have
// their offline typing delivered as direct edits when it comes back.
test("the bridge sends nothing after a connection that no longer allows editing", { timeout: 30_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "librepaper-bridge-access-"));
  let details = 0;
  let updates = 0;
  const server = createServer((request, response) => {
    const body = request.url.startsWith("/api/documents/")
      // Opening the project is allowed. The check after connecting is not.
      ? { document_id: "doc-1", can_edit: details++ === 0 }
      : {};
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  });
  server.on("upgrade", (request, socket) => {
    const accept = createHash("sha1")
      .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    // Client frames are masked. Leaving is announced, but no edit is sent.
    socket.on("data", (data) => {
      const short = data[1] & 0x7f;
      const at = short === 126 ? 4 : short === 127 ? 10 : 2;
      const text = data.subarray(at + 4).map((byte, index) => byte ^ data[at + index % 4]).toString();
      if (/doc-open|doc-update/.test(text)) updates++;
    });
    socket.on("error", () => {});
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const child = spawn(process.env.BUN || "bun", [join(import.meta.dirname, "bridge.mjs")], {
    env: { ...process.env, HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, XDG_DATA_HOME: home },
    stdio: ["pipe", "pipe", "inherit"],
  });
  try {
    const answer = await new Promise((resolve, reject) => {
      let buffer = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        buffer += chunk;
        for (const line of buffer.split("\n").slice(0, -1)) {
          const frame = JSON.parse(line);
          if (frame.id === 1) resolve(frame);
        }
      });
      child.once("error", reject);
      child.once("exit", () => reject(new Error("the bridge exited")));
      child.stdin.write(`${JSON.stringify({ id: 1, method: "open", params: { server: `http://127.0.0.1:${server.address().port}`, slug: "paper", token: "lp_test" } })}\n`);
    });
    assert.match(String(answer.error), /no longer editable/);
    assert.equal(details, 2);
    assert.equal(updates, 0, "the project is neither joined nor edited");
  } finally {
    child.kill();
    server.closeAllConnections();
    server.close();
    await rm(home, { recursive: true, force: true });
  }
});
