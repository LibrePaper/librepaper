// Arranges the diagnostics the Issues tab shows.
//
// The tab used to give every diagnostic its own card, so one bibliography with
// forty duplicate keys buried the one error that broke the output. This module
// turns a flat list into something a reader can scan: exact repeats are
// dropped, similar diagnostics (the same message with its quoted names, paths
// and numbers taken out) share one group row, and each row gets an
// actionability tier.
//
// Rows are ranked by tier first, then by where they sit in the document, and
// only then by how often they occur. A count says how noisy a problem is, not
// whether it breaks the output; a broken reference on line 50 should be met
// before a warning repeated forty times on line 1.
//
// Pure logic: no DOM, no messages, nothing user-visible lives here.

/** @typedef {{severity?: string, message: string, file?: string, line?: number, column?: number, hints?: string[], code?: string, source?: string}} Item */
/** @typedef {{item: Item, count: number, items: Item[]}} Entry */
/** @typedef {{kind: "single", key: string, item: Item, count: 1, tier: number}} SingleRow */
/** @typedef {{kind: "group", key: string, item: Item, count: number, tier: number, entries: Entry[]}} GroupRow */
/** @typedef {SingleRow | GroupRow} Row */
/** @typedef {{rows: Row[], noise: Row[], count: number}} Section */

/// A bucket needs this many similar items before it is shown as one group.
export const GROUP_MIN = 3;

/// Lower tiers are more actionable and sort first.
export const TIER = { broken: 0, unknown: 1, hygiene: 2, noise: 3 };

// Broken output comes first: a missing reference means the document comes out
// wrong. Data hygiene (duplicates, deprecations, unused labels) is worth fixing
// but changes nothing on the page. Typesetting noise (overfull boxes, PDF string
// tokens) is the typesetter reporting layout it has already coped with. Unknown
// sorts between broken and hygiene, so a kind of warning nobody has classified
// is never buried under hygiene. Adding a pattern is adding a row; the first
// row that matches wins.
const TIERS = [
  { tier: TIER.broken, match: /^(LaTeX Warning: )?(Citation|Reference) .*undefined/i },
  { tier: TIER.broken, match: /There were undefined (references|citations)/i },
  { tier: TIER.broken, match: /(citation|reference|label|key).*\b(not found|does not exist|undefined)\b/i },
  { tier: TIER.broken, match: /\b(multiply[- ]defined|defined more than once)\b/i },
  { tier: TIER.broken, match: /\b(no such file|file .* not found|could not (fetch|find|load|open)|cannot find)\b/i },
  { tier: TIER.broken, match: /^No (label|footnote|file) named/i },
  {
    tier: TIER.broken,
    codes: ["CouldNotFetchResource", "ReferenceNotFound", "CouldNotLoadIncludeFile", "unknown-label", "missing-file", "unknown-footnote", "duplicate-label"],
  },
  { tier: TIER.noise, match: /^(Overfull|Underfull) \\[hv]box/ },
  { tier: TIER.noise, match: /Token not allowed in a PDF string/i },
  { tier: TIER.noise, match: /Font shape .* in size .* not available/i },
  { tier: TIER.noise, match: /size substitutions with differences/i },
  { tier: TIER.hygiene, match: /\bduplicate\b/i },
  { tier: TIER.hygiene, match: /deprecat/i },
  { tier: TIER.hygiene, match: /Font shape .* undefined/i },
  { tier: TIER.hygiene, match: /unknown font family/i },
  { tier: TIER.hygiene, match: /Label\(s\) may have changed|Rerun to get/i },
  { tier: TIER.hygiene, codes: ["DuplicateIdentifier", "DuplicateNoteReference", "unused-footnote", "unused-target", "unused-bibliography"] },
];

// Quoted spans, LaTeX style first. Each alternative stops at its own closing
// mark on the same line, so a span never runs on into the next one.
const QUOTED_SPAN = /`[^`\n]*?'|`[^`\n]*?`|'[^'\n]*'|"[^"\n]*"|‘[^’\n]*’|“[^”\n]*”/g;

// A quoted span or a number. Spans are kept as they are, so the names in
// `smith2020' and `smith2021' stay apart; numbers outside them are blanked.
const QUOTED_OR_NUMBER = new RegExp(`(${QUOTED_SPAN.source})|\\d+(?:\\.\\d+)?`, "g");

/** @param {unknown} message @returns {string} */
function firstLine(message) {
  return String(message ?? "").split("\n")[0];
}

/** @param {Item} item @returns {number} */
export function tierOf(item) {
  const message = String(item.message ?? "");
  for (const row of TIERS) {
    if (row.match?.test(message) || row.codes?.includes(item.code)) return row.tier;
  }
  return TIER.unknown;
}

/// The grouping key of a diagnostic: its first line with quoted spans, paths
/// and numbers replaced, so that messages differing only in those share a key.
/// `code` is deliberately not used: Pandoc's CiteprocWarning code covers
/// unrelated messages.
/** @param {Item} item @returns {string} */
export function groupKey(item) {
  return firstLine(item.message)
    .replace(QUOTED_SPAN, "Q")
    .replace(/\S+/g, (token) => (token.includes("/") && /\.[A-Za-z0-9]+$/.test(token) ? "P" : token))
    .replace(/\d+(?:\.\d+)?/g, "N")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/// Within a group, the entry key merges occurrences that differ only in their
/// numbers. Quoted text is kept, so different citation keys stay separate.
/** @param {Item} item @returns {string} */
function entryKey(item) {
  return firstLine(item.message)
    .replace(QUOTED_OR_NUMBER, (match, quoted) => quoted ?? "N")
    .replace(/\s+/g, " ")
    .trim();
}

/// Errors, warnings and notes are the three sections of the tab.
/** @param {Item} item @returns {"errors" | "warnings" | "notes"} */
function severityClass(item) {
  if (item.severity === "warning") return "warnings";
  if (item.severity === "info") return "notes";
  return "errors";
}

/// The location of an item as a tuple, compared element by element. Unlocated
/// items go last; then items in the main file; then by file, line and column.
/** @param {Item} item @param {string} entry @returns {[number, number, string, number, number]} */
function locationKey(item, entry) {
  const file = item.file || entry;
  return [
    item.file || item.line > 0 ? 0 : 1,
    file === "" || file === entry ? 0 : 1,
    file,
    item.line ?? 0,
    item.column ?? 0,
  ];
}

/** @param {Item} a @param {Item} b @param {string} entry @returns {number} */
function compareLocation(a, b, entry) {
  const ka = locationKey(a, entry);
  const kb = locationKey(b, entry);
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] < kb[i]) return -1;
    if (ka[i] > kb[i]) return 1;
  }
  return 0;
}

/** @param {string} a @param {string} b @returns {number} */
function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** @param {Row} a @param {Row} b @param {string} entry @returns {number} */
function compareRows(a, b, entry) {
  return a.tier - b.tier
    || compareLocation(a.item, b.item, entry)
    || b.count - a.count
    || compareText(String(a.item.message ?? ""), String(b.item.message ?? ""));
}

/// Drops exact repeats: same severity class, file (or entry), line, column and
/// message. The first occurrence is kept.
/** @param {Item[]} items @param {string} entry @returns {Item[]} */
function dedupe(items, entry) {
  const seen = new Set();
  const kept = [];
  for (const item of items) {
    const signature = JSON.stringify([
      severityClass(item),
      item.file || entry,
      item.line ?? null,
      item.column ?? null,
      item.message ?? "",
    ]);
    if (seen.has(signature)) continue;
    seen.add(signature);
    kept.push(item);
  }
  return kept;
}

/// A group row for a bucket of at least GROUP_MIN similar items, which are
/// already in location order.
/** @param {string} key @param {Item[]} bucket @param {string} entry @returns {GroupRow} */
function groupRow(key, bucket, entry) {
  const byEntry = new Map();
  for (const item of bucket) {
    const k = entryKey(item);
    if (!byEntry.has(k)) byEntry.set(k, []);
    byEntry.get(k).push(item);
  }
  const entries = [...byEntry.values()]
    .map((items) => ({ item: items[0], count: items.length, items }))
    .sort((a, b) => compareLocation(a.item, b.item, entry));
  return {
    kind: "group",
    key,
    item: bucket[0],
    count: bucket.length,
    tier: tierOf(bucket[0]),
    entries,
  };
}

/// One severity class: bucket similar items, then split the rows into the
/// visible rows and the noise rows, each ranked.
/** @param {Item[]} items @param {string} entry @returns {Section} */
function section(items, entry) {
  const ordered = [...items].sort((a, b) => compareLocation(a, b, entry));
  const buckets = new Map();
  for (const item of ordered) {
    const key = groupKey(item);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(item);
  }

  /** @type {Row[]} */
  const all = [];
  for (const [key, bucket] of buckets) {
    if (bucket.length >= GROUP_MIN) {
      all.push(groupRow(key, bucket, entry));
    } else {
      for (const item of bucket) {
        all.push({ kind: "single", key, item, count: 1, tier: tierOf(item) });
      }
    }
  }

  const rows = all.filter((row) => row.tier !== TIER.noise);
  const noise = all.filter((row) => row.tier === TIER.noise);
  rows.sort((a, b) => compareRows(a, b, entry));
  noise.sort((a, b) => compareRows(a, b, entry));
  return { rows, noise, count: all.reduce((total, row) => total + row.count, 0) };
}

/// Arranges diagnostics for the Issues tab. `entry` is the main file of the
/// document: items in it, or with no file, come before items in other files.
/** @param {Item[]} items @param {{entry?: string}} [options] @returns {{errors: Section, warnings: Section, notes: Section}} */
export function arrange(items, { entry = "" } = {}) {
  const classes = { errors: /** @type {Item[]} */ ([]), warnings: /** @type {Item[]} */ ([]), notes: /** @type {Item[]} */ ([]) };
  for (const item of dedupe(items, entry)) classes[severityClass(item)].push(item);
  return {
    errors: section(classes.errors, entry),
    warnings: section(classes.warnings, entry),
    notes: section(classes.notes, entry),
  };
}
