const file = "src/lib/project-session.js";
const suites = ["tests/unit/project-session.mjs"];

const opening = "src/lib/reader/opening.svelte.js";
const openingSuite = "tests/unit/opening-sequence.mjs";

export const mutations = [
  {
    name: "treat zero pending work as durable coverage when closing after a storage failure",
    file: opening,
    suites: [openingSuite],
    before: "        if (state.persistence.serverDurable || state.persistence.canCloseAfterHydrationFailure) {",
    after: "        if (!state.persistence.pending || state.persistence.serverDurable || state.persistence.canCloseAfterHydrationFailure) {",
  },
  {
    name: "block controlled close even after the unread cache was preserved and live edits were covered",
    file: opening,
    suites: [openingSuite],
    before: "        if (state.persistence.serverDurable || state.persistence.canCloseAfterHydrationFailure) {",
    after: "        if (state.persistence.serverDurable) {",
  },
  {
    name: "report a server save despite an explicit negative durable receipt",
    file: opening,
    suites: [openingSuite],
    before: '      if (!persistence.joined || persistence.pending || persistence.serverDurable === false) return "";',
    after: '      if (!persistence.joined || persistence.pending) return "";',
  },
  {
    name: "discard unread offline edits after a terminal short join",
    file,
    suites: ["tests/unit/offline-persistence.mjs"],
    before: '      && hydration !== "failed" && !facts?.failed && !facts?.secondaryError && !facts?.deferredPieces;',
    after: "      && !facts?.deferredPieces;",
  },
  {
    name: "require durable coverage to advance beyond the saved edit",
    file, suites,
    before: "return relation === 0 || relation === 1;",
    after: "return relation === 1;",
  },
  {
    name: "exclude restored offline edits from the save target",
    file, suites,
    before: "    rememberLocalTarget();\n    hydrationCaptured = true;",
    after: "    hydrationCaptured = true;",
  },
  {
    name: "measure the save target against later incoming peer edits",
    file, suites,
    before: "durableCoverage.compare(saveTarget)",
    after: "durableCoverage.compare(doc.oplogVersion())",
  },
  {
    name: "keep retrying after receipt of durable coverage",
    file, suites,
    before: "      if (coveredByDurable()) {\n        clearPressureTimer();",
    after: "      if (coveredByDurable()) {",
  },
  {
    name: "resend the already durable prefix after pressure",
    file, suites,
    before: "catchUp(encode(mergeVectors(refusedHead, durableCoverage).encode()));",
    after: "catchUp(encode(refusedHead.encode()));",
  },
  {
    name: "drop the timestamp on a durable receipt",
    file, suites,
    before: "      mergeDurableCoverage(vector);\n      lastAckAt = Date.now();",
    after: "      mergeDurableCoverage(vector);",
  },
  {
    name: "leave the exact acknowledgement boundary outstanding",
    file, suites,
    before: "if (mine <= upTo) {",
    after: "if (mine < upTo) {",
  },
  {
    name: "let transport acknowledgement cancel pressure recovery",
    file, suites,
    before: "      pressureEased();\n      for (const mine of unacknowledged) {",
    after: "      pressureEased();\n      clearPressureTimer();\n      for (const mine of unacknowledged) {",
  },
  {
    name: "keep pressure retries at the initial delay",
    file, suites,
    before: "Math.min(pressureDelay * 2, PRESSURE_RETRY_MAX_MS)",
    after: "PRESSURE_RETRY_MS",
  },
  {
    name: "leave the refused retry scheduled after disconnect",
    file, suites,
    before: "      clearPresenceTimer();\n      clearPressureTimer();\n      report();",
    after: "      clearPresenceTimer();\n      report();",
  },
  {
    name: "round the number of large update chunks down",
    file, suites,
    before: "Math.ceil(update.byteLength / UPDATE_CHUNK_BYTES)",
    after: "Math.floor(update.byteLength / UPDATE_CHUNK_BYTES)",
  },
  {
    name: "number update chunks from one",
    file, suites,
    before: "        index,\n        update: encode(update.subarray",
    after: "        index: index + 1,\n        update: encode(update.subarray",
  },
  {
    name: "give the update end frame a new sequence number",
    file, suites,
    before: 'send({ type: "doc-update-end", seq: mine });',
    after: 'send({ type: "doc-update-end", seq: mine + 1 });',
  },
  {
    name: "advertise a rounded byte length for chunked updates",
    file, suites,
    before: 'send({ type: "doc-update-start", seq: mine, size: update.byteLength, chunks });',
    after: 'send({ type: "doc-update-start", seq: mine, size: chunks * UPDATE_CHUNK_BYTES, chunks });',
  },
  {
    name: "ignore the server head when recovering a gap",
    file, suites,
    before: "      pressureEased();\n      catchUp(vector);",
    after: '      pressureEased();\n      catchUp("");',
  },
  {
    name: "accept an older protocol on the join state",
    file, suites,
    before: 'if (state.protocol !== "librepaper.room.v3") {',
    after: 'if (!["librepaper.room.v2", "librepaper.room.v3"].includes(state.protocol)) {',
  },
  {
    name: "merge participants by browser tab instead of account",
    file, suites,
    before: 'const group = state?.account ? `account:${state.account}` : (state?.tab || key);',
    after: "const group = state?.tab || key;",
  },
  {
    name: "retain an idle tab over the same account's editing tab",
    file, suites,
    before: "if (!seen || (!seen.file && entry.file)) byGroup.set(group, entry);",
    after: "if (!seen) byGroup.set(group, entry);",
  },
  {
    name: "include other tabs for the local account among participants",
    file, suites,
    before: "        if (state?.account && state.account === person.accountId) continue;\n",
    after: "",
  },
  {
    name: "remove a renamed entry using its cached path",
    file, suites,
    before: "file.id === entry.id && file.kind === entry.kind && file.path === entry.path",
    after: "file.id === entry.id && file.kind === entry.kind",
  },
  {
    name: "report a read-only error for suggest-only file creation",
    file, suites,
    before: "    if (suggestOnly) throw new Error(m.common_project_suggest_only());\n  }\n\n  return {",
    after: "    if (suggestOnly) throw new Error(m.common_project_read_only());\n  }\n\n  return {",
  },
];
