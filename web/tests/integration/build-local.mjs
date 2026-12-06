// The protocol 3 render contract, using the production client and fake HTTP.
import assert from "node:assert/strict";
import * as client from "../../src/lib/desktop/client.js";
import { formOf } from "../helpers/form-body.mjs";

globalThis.window = { __LIBREPAPER_DESKTOP__: { base: "lp-local://localhost/", version: "test" } };
client._testing.reset();
client._testing.inject({ wait: () => Promise.resolve() });
client.configure({ project: "paper", origin: "https://app.test" });

const hex = async (bytes) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
function response(status, body, bytes = null) { return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => new TextDecoder().decode(bytes || new Uint8Array()), arrayBuffer: async () => (bytes || new Uint8Array()).buffer, clone() { return response(status, body, bytes); } }; }
const descriptor = async (bytes) => ({ size: bytes.byteLength, sha256: await hex(bytes) });
const tree = { main: "chapters/paper.tex", texts: { "chapters/paper.tex": "\\documentclass{article}" }, assets: { "figures/dot.png": new Uint8Array([0xff, 0x00, 0x80]) } };

// One finished job, with the three outputs a render can return.
const artifact = new TextEncoder().encode("%PDF-fake");
const synctex = new Uint8Array([0x1f, 0x8b, 0x08, 0x00]);
const log = new TextEncoder().encode("This is latexmk");
let submitted;
let form;
client._testing.inject({ fetch: async (url, init = {}) => {
  if (url.endsWith("/jobs") && init.method === "POST") { form = await formOf(init); submitted = JSON.parse(await form.get("job").text()); return response(202, { id: "job-1" }); }
  if (url.endsWith("/jobs/job-1")) return response(200, { id: "job-1", status: "done", exit: 0, outputs: { artifact: await descriptor(artifact), synctex: await descriptor(synctex), log: await descriptor(log) } });
  if (url.endsWith("/jobs/job-1/files/artifact")) return response(200, {}, artifact);
  if (url.endsWith("/jobs/job-1/files/synctex")) return response(200, {}, synctex);
  if (url.endsWith("/jobs/job-1/files/log")) return response(200, {}, log);
  throw new Error(`unexpected request ${url}`);
} });
const progress = [];
const sourceTreeDigest = "a".repeat(64);
const result = await client.runRender(
  { job: { snapshot: sourceTreeDigest, generation: 4.9, deadlineSeconds: 60 }, tree, format: "latex", output: "pdf" },
  { onProgress: (entry) => progress.push(entry) },
);
assert.equal(result.ok, true);
assert.deepEqual([...result.artifact], [...artifact]);
assert.deepEqual([...result.synctex], [...synctex]);
assert.equal(result.log, "This is latexmk");
assert.deepEqual(result.notices, [], "a status without notices gives an empty list");
assert.deepEqual(result.provenance, { backend: "local", format: "latex", output: "pdf" });
assert.deepEqual(progress.map((entry) => entry.done), [0, 1]);

// The job names what to render and never how: no command, kind or builder.
assert.deepEqual(Object.keys(submitted).sort(), ["binding_id", "entrypoint", "format", "generation", "manifest", "options", "origin", "output", "project", "protocol", "snapshot"]);
assert.equal(submitted.protocol, 3);
assert.equal(submitted.project, "paper");
assert.equal(submitted.origin, "https://app.test");
assert.equal(submitted.snapshot, sourceTreeDigest);
assert.equal(submitted.generation, 4);
assert.equal(submitted.format, "latex");
assert.equal(submitted.output, "pdf");
assert.equal(submitted.entrypoint, "chapters/paper.tex");
assert.equal(submitted.binding_id, "hosted");
assert.deepEqual(submitted.options, { deadline_seconds: 60 });
assert.deepEqual(submitted.manifest.map((file) => file.path).sort(), ["chapters/paper.tex", "figures/dot.png"]);
assert.ok(submitted.manifest.every((file) => /^[0-9a-f]{64}$/.test(file.sha256) && file.size > 0));
const sent = form.getAll("file");
assert.deepEqual(sent.map((file) => file.name).sort(), ["chapters/paper.tex", "figures/dot.png"]);
assert.deepEqual([...new Uint8Array(await sent.find((file) => file.name === "figures/dot.png").arrayBuffer())], [0xff, 0x00, 0x80]);

// The render goes to the hosted workspace, and the deadline defaults.
await client.runRender({ job: { snapshot: "s", generation: 1 }, tree, format: "latex", output: "pdf" });
assert.equal(submitted.binding_id, "hosted");
assert.deepEqual(submitted.options, { deadline_seconds: 1200 });

// A failed job still returns its log, and says why it failed.
client._testing.inject({ fetch: async (url, init = {}) => {
  if (url.endsWith("/jobs") && init.method === "POST") return response(202, { id: "bad-1" });
  if (url.endsWith("/jobs/bad-1")) return response(200, { id: "bad-1", status: "failed", exit: 1, error: "typst failed", outputs: { log: await descriptor(log) } });
  if (url.endsWith("/jobs/bad-1/files/log")) return response(200, {}, log);
  throw new Error(`unexpected failed-job request ${url}`);
} });
const failed = await client.runRender({ job: {}, tree, format: "latex", output: "pdf" });
assert.equal(failed.ok, false);
assert.equal(failed.artifact, null);
assert.equal(failed.synctex, null);
assert.equal(failed.error, "typst failed");
assert.equal(failed.log, "This is latexmk");

// A job status carries the Run directory notices back with the result.
client._testing.inject({ fetch: async (url, init = {}) => {
  if (url.endsWith("/jobs") && init.method === "POST") return response(202, { id: "notice-1" });
  if (url.endsWith("/jobs/notice-1")) return response(200, { id: "notice-1", status: "done", exit: 0, outputs: {}, notices: [{ kind: "clash", path: "data/x.csv" }, { kind: "not-linked", path: "big" }] });
  throw new Error(`unexpected notice-job request ${url}`);
} });
const noticed = await client.runRender({ job: {}, tree, format: "quarto", output: "html" });
assert.deepEqual(noticed.notices, [{ kind: "clash", path: "data/x.csv" }, { kind: "not-linked", path: "big" }]);

// A success that returned no result file is not a success.
client._testing.inject({ fetch: async (url, init = {}) => {
  if (url.endsWith("/jobs") && init.method === "POST") return response(202, { id: "empty-1" });
  if (url.endsWith("/jobs/empty-1")) return response(200, { id: "empty-1", status: "done", exit: 0, outputs: {} });
  throw new Error(`unexpected empty-job request ${url}`);
} });
assert.equal((await client.runRender({ job: {}, tree, format: "latex", output: "pdf" })).ok, false);

// An output that does not match the digest the status announced is refused.
client._testing.inject({ fetch: async (url, init = {}) => {
  if (url.endsWith("/jobs") && init.method === "POST") return response(202, { id: "corrupt-1" });
  if (url.endsWith("/jobs/corrupt-1")) return response(200, { id: "corrupt-1", status: "done", exit: 0, outputs: { artifact: await descriptor(artifact) } });
  if (url.endsWith("/jobs/corrupt-1/files/artifact")) return response(200, {}, new TextEncoder().encode("BAD"));
  throw new Error(`unexpected corrupt-output request ${url}`);
} });
await assert.rejects(client.runRender({ job: {}, tree, format: "latex", output: "pdf" }), /wrong (digest|size)/);

// An abort that lands before the job is submitted stops the render there:
// nothing has been sent, so nothing is cancelled.
let posted = false;
let cancelSent = false;
client._testing.inject({ fetch: async (url, init = {}) => {
  if (url.endsWith("/jobs") && init.method === "POST") { posted = true; return response(202, { id: "job-early" }); }
  if (url.endsWith("/cancel")) { cancelSent = true; return response(200, {}); }
  throw new Error(`unexpected pre-submission request ${url}`);
} });
const early = new AbortController();
const beforeSubmit = client.runRender({ job: {}, tree, format: "latex", output: "pdf" }, { signal: early.signal });
early.abort();
await assert.rejects(beforeSubmit, (error) => error?.name === "Canceled");
assert.equal(posted, false, "no job is submitted once the signal is aborted");
assert.equal(cancelSent, false, "nothing is cancelled when nothing was submitted");

// An abort that lands while the job is being polled cancels it.
let canceled = false;
let sawFirstPoll;
const firstPoll = new Promise((resolve) => { sawFirstPoll = resolve; });
client._testing.inject({ fetch: async (url, init = {}) => {
  if (url.endsWith("/jobs") && init.method === "POST") return response(202, { id: "job-2" });
  if (url.endsWith("/jobs/job-2")) { sawFirstPoll(); return response(200, { id: "job-2", status: "running" }); }
  if (url.endsWith("/jobs/job-2/cancel")) { canceled = true; return response(200, {}); }
  throw new Error(`unexpected cancellation request ${url}`);
} });
const controller = new AbortController();
const pending = client.runRender({ job: {}, tree, format: "latex", output: "pdf" }, { signal: controller.signal });
await firstPoll;
controller.abort();
await assert.rejects(pending, (error) => error?.name === "Canceled");
assert.equal(canceled, true, "a job being polled is canceled when the signal aborts");

let admitted = false;
canceled = false;
client._testing.inject({ fetch: async (url, init = {}) => {
  if (url.endsWith("/jobs") && init.method === "POST") return response(202, { id: "job-3" });
  if (url.endsWith("/jobs/job-3") && init.method === "GET") {
    admitted = true;
    return new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("canceled", "AbortError")), { once: true }));
  }
  if (url.endsWith("/jobs/job-3/cancel")) { canceled = true; return response(200, {}); }
  throw new Error(`unexpected in-flight cancellation request ${url}`);
} });
const duringPoll = new AbortController();
const polling = client.runRender({ job: {}, tree, format: "latex", output: "pdf" }, { signal: duringPoll.signal });
while (!admitted) await new Promise((resolve) => setImmediate(resolve));
duringPoll.abort();
await assert.rejects(polling, (error) => error?.name === "Canceled");
assert.equal(canceled, true, "an admitted job is canceled when its status request is aborted");

// A submission whose response was lost is never retried.
let submissions = 0;
client._testing.inject({ fetch: async (url, init = {}) => {
  if (url.endsWith("/jobs") && init.method === "POST") { submissions += 1; throw Object.assign(new Error("response lost"), { name: "Unreachable" }); }
  throw new Error(`unexpected retry request ${url}`);
} });
await assert.rejects(client.runRender({ job: {}, tree, format: "latex", output: "pdf" }), /could not reach its local service/);
assert.equal(submissions, 1);

// A command is saved or reset by key, and a reset carries no command.
const sentRecords = [];
client._testing.inject({ fetch: async (url, init = {}) => {
  sentRecords.push([init.method, url.replace("lp-local://localhost/librepaper/local/", ""), JSON.parse(init.body)]);
  return response(200, { ok: true });
} });
await client.setRenderer("typst.pdf", { command: ["typst", "compile", "{input}", "{stem}.pdf"], result: "{stem}.pdf" });
await client.resetRenderer("quarto.html");
assert.deepEqual(sentRecords, [
  ["PUT", "renderers/typst.pdf", { command: ["typst", "compile", "{input}", "{stem}.pdf"], result: "{stem}.pdf" }],
  ["PUT", "renderers/quarto.html", { reset: true }],
]);

// Version negotiation. The global starts as an app from before `protocol`.
// Each case sets its own global and restores the legacy one at the end.
const legacyShell = globalThis.window.__LIBREPAPER_DESKTOP__;
const newerShell = { base: "lp-local://localhost/", version: "4.0.0", protocol: { oldest: 4, current: "4.0.0" } };

// A call that needs a newer route is refused before anything is sent.
let refusedFetches = 0;
client._testing.inject({ fetch: async () => { refusedFetches += 1; return response(200, {}); } });
await assert.rejects(client.send("GET", "backups", { since: "9.0.0" }), (error) => error?.name === "DesktopFeatureOutdated");
assert.equal(refusedFetches, 0);

// A legacy app that refuses a newer job in its own words is an app_outdated mismatch.
client._testing.inject({ fetch: async () => response(400, { error: "bad protocol 3 job description: x" }) });
await assert.rejects(client.send("POST", "jobs", { jsonBody: {} }), (error) => error?.name === "DesktopMismatch" && error.outcome === "app_outdated" && error.status === 400);

// Any other refusal from a legacy app keeps its own message.
client._testing.inject({ fetch: async () => response(400, { error: "some render failure" }) });
await assert.rejects(client.send("POST", "jobs", { jsonBody: {} }), (error) => error?.name === "Refused" && error.message === "some render failure");

// An app whose range starts above this page is refused before any request.
globalThis.window.__LIBREPAPER_DESKTOP__ = newerShell;
let newerFetches = 0;
client._testing.inject({ fetch: async () => { newerFetches += 1; return response(200, {}); } });
await assert.rejects(client.send("GET", "backups"), (error) => error?.name === "DesktopMismatch" && error.outcome === "server_outdated");
assert.equal(newerFetches, 0);
globalThis.window.__LIBREPAPER_DESKTOP__ = legacyShell;

// No request carries a version header, feature or management.
const seenHeaders = [];
client._testing.inject({ fetch: async (url, init = {}) => { seenHeaders.push(init.headers ?? {}); return response(200, { ok: true }); } });
await client.send("GET", "backups");
await client.manage("/status");
assert.equal(seenHeaders.length, 2);
assert.ok(seenHeaders.every((headers) => !Object.keys(headers).some((key) => key.toLowerCase() === "x-librepaper-protocol")));

// A job status this page does not know is not terminal: polling continues until done.
let polls = 0;
client._testing.inject({ fetch: async (url, init = {}) => {
  if (url.endsWith("/jobs") && init.method === "POST") return response(202, { id: "job-4" });
  if (url.endsWith("/jobs/job-4")) {
    polls += 1;
    return response(200, { id: "job-4", status: polls < 3 ? "scheduled" : "done", exit: 0, outputs: {} });
  }
  throw new Error(`unexpected poll request ${url}`);
} });
const polled = await client.runRender({ job: {}, tree, format: "latex", output: "pdf" });
assert.equal(polls, 3);
assert.equal(polled.ok, false, "a done job with no artifact is not ok");

client._testing.reset();
globalThis.window.__LIBREPAPER_DESKTOP__ = legacyShell;
console.log("build-local: protocol 3 render jobs, outputs, cancellation, folder fallback, renderer records and version negotiation passed");
