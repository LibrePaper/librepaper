const transactions = "edit-transactions";
const sourceEdits = "source-edits";
const history = "edit-history";
const browserHistory = "browser-edit-history";
const selection = "editor-selection";
const patches = "text-patches";
const session = "document-session";
const controller = "editor-controller";
const insert = "insert-plan";

function mutation(module, name, before, after, suites = [module]) {
  return {
    name,
    file: `src/lib/${module}.js`,
    suites: suites.map(suite => `tests/unit/${suite}.mjs`),
    before,
    after,
  };
}

export const mutations = [
  mutation(transactions, "accept edit plans for an identically named file in another document",
    "a?.doc === b.doc && ", ""),
  mutation(transactions, "accept edit plans after the target has moved",
    "a.path === b.path && ", ""),
  mutation(transactions, "accept a replacement text container with identical content",
    " && a.containerId === b.containerId", ""),
  mutation(sourceEdits, "ignore an edit's expected source slice",
    " || splitsPair(base, to) ||\n        base.slice(from, to) !== expected",
    " || splitsPair(base, to)", [transactions]),
  mutation(sourceEdits, "reverse insertions at the same source offset",
    "const changes = [...edits];", "const changes = [...edits].reverse();", [transactions]),
  mutation(transactions, "preserve adjacent edits as separate replacements",
    "if (previous?.to === from) {", "if (previous?.to === from && previous.from === from) {",
    [transactions, "transaction-trace"]),
  mutation(transactions, "acknowledge a stale snapshot after a committed replacement",
    "return acknowledgeEditPlan(plan, binding?.snapshot ?? null);",
    "return binding?.snapshot ?? null;"),
  mutation(transactions, "allow a caret inside a UTF-16 surrogate pair",
    "offset <= source.length && !splitsPair(source, offset)", "offset <= source.length"),
  mutation(history, "report redo success without applying the redo",
    "  manager.redo();\n  return true;", "  return true;", [transactions]),
  mutation(browserHistory, "split every edit inside a Vim insert session",
    "inserting ? MERGE_SESSION : mergeInterval", "inserting ? 0 : mergeInterval", [history]),
  mutation(browserHistory, "merge successive Vim insert sessions into one undo step",
    "      if (inserting) return;\n      pendingVimBoundary = true;",
    "      if (inserting) return;", [history]),
  mutation(browserHistory, "merge the first edit after switching editor mode",
    "if (changed) pendingLocalBoundary = true;", "if (changed) pendingLocalBoundary = false;", [history]),
  mutation(browserHistory, "leave undo merging disabled after switching editor mode",
    "      isolatingLocalEdit = false;\n      applyMergeInterval();",
    "      isolatingLocalEdit = false;", [history]),
  mutation(history, "include maintenance commits in document undo",
    "excludeOriginPrefixes: [DIRECTORY_ORIGIN, ANCHORS_ORIGIN, LINE_ENDINGS_ORIGIN, PRUNE_ORIGIN]",
    "excludeOriginPrefixes: [DIRECTORY_ORIGIN, ANCHORS_ORIGIN, LINE_ENDINGS_ORIGIN]"),
  mutation(history, "omit RPC undo boundaries",
    "reviewManager.captureRpc(() => withUndoGroup(manager, write), fileId)",
    "reviewManager.captureRpc(write, fileId)"),
  mutation(selection, "report all selections as forward",
    'direction: main.head < main.anchor ? "backward" : "forward"', 'direction: "forward"'),
  mutation(selection, "use the anchor as the start of backward selections",
    "from: Math.min(anchor, head)", "from: anchor"),
  mutation(selection, "accept a visual selection from an old parse mount",
    " && current.mountToken === captured.mountToken", ""),
  mutation(session, "keep notifying a retired document observer",
    "      if (notify === listener) notify = undefined;\n", ""),
  mutation(session, "miss revision updates without a view",
    "  const stopTracking = doc.subscribe(batch => {",
    "  const stopTracking = doc.subscribe(batch => {\n    if (!notify) return;"),
  mutation(session, "accept a target snapshot with different source than the adapter captured",
    "(location.containerId !== undefined && snapshot.file.containerId !== location.containerId) ||\n          (location.source !== undefined && snapshot.source !== location.source)",
    "(location.containerId !== undefined && snapshot.file.containerId !== location.containerId)"),
  mutation(controller, "keep Insert dialog targets after detaching their surface",
    "return target && isCurrentInsertTarget(target) ? target : undefined;", "return target;"),
  mutation(controller, "accept a mapped Visual selection against outdated displayed source",
    " || displayedSource !== source", ""),
  mutation(insert, "allow an additional Insert edit to touch the changed text boundary",
    "if (to < stablePrefix) return { from, to, insert };",
    "if (to <= stablePrefix) return { from, to, insert };"),
  mutation(insert, "rebase an additional Insert edit onto an ambiguous repeated passage",
    "const stablePrefix = Math.min(prefix, sharedLength - suffix);", "const stablePrefix = prefix;"),
  mutation(patches, "count UTF-16 units as UTF-8 patch offsets",
    "bytes += encoder.encode(from.slice(units, index)).length;", "bytes += index - units;"),
  mutation(patches, "use the replacement range to end the original byte span",
    "const end = at(toA);", "const end = at(toB);"),
  mutation(patches, "use old source text as the patch replacement",
    "replacement: to.slice(fromB, toB)", "replacement: from.slice(fromA, toA)"),
];
