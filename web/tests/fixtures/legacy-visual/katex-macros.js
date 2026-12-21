import { balancedGroupEnd } from "../../../src/lib/prosemirror-shared/inline-scanner.js";
import { projectComments } from "../../../src/lib/prosemirror-shared/comments.js";

const provided_ = Symbol("provided");
// Longer texts are never scanned, so a pathological file cannot stall typing.
const maxScannedLength = 2_000_000;
const space = (source, at) => { while (/\s/.test(source[at] || "")) at++; return at; };
const group = (source, at) => balancedGroupEnd(source, at, source[at], source[at] === "[" ? "]" : "}");
const starter = /\\(newcommand|renewcommand|providecommand|NewDocumentCommand|RenewDocumentCommand|ProvideDocumentCommand|DeclareMathOperator|def)(\*?)(?![A-Za-z@])/g;
const includeCommand = /\\(?:input|include|usepackage|RequirePackage)\b/g;

/** Read a control-sequence name given as {\name} or \name. */
function readName(source, at) {
  let cursor = space(source, at);
  if (source[cursor] === "{") {
    const end = group(source, cursor);
    if (end == null) return null;
    const name = source.slice(cursor + 1, end - 1).trim();
    return /^\\[A-Za-z@]+$/.test(name) ? { name, end } : null;
  }
  const command = /^\\[A-Za-z@]+/.exec(source.slice(cursor, cursor + 200));
  return command ? { name: command[0], end: cursor + command[0].length } : null;
}

/** Parse one definition starting after its keyword; null when KaTeX cannot express it. */
function parseDefinition(code, keyword, at) {
  const named = readName(code, at);
  if (!named) return null;
  let cursor = named.end, arity = 0;
  if (keyword === "def") {
    // Only consecutive, delimiter-free parameters #1#2... are supported.
    cursor = space(code, cursor);
    while (code[cursor] === "#") {
      if (code[cursor + 1] !== String(arity + 1)) return null;
      arity++; cursor += 2;
      cursor = space(code, cursor);
    }
  } else if (/Document/.test(keyword)) {
    cursor = space(code, cursor);
    if (code[cursor] !== "{") return null;
    const end = group(code, cursor);
    if (end == null) return null;
    const spec = code.slice(cursor + 1, end - 1).replace(/\s+/g, "");
    if (!/^m*$/.test(spec)) return null;
    arity = spec.length;
    cursor = end;
  } else {
    cursor = space(code, cursor);
    if (code[cursor] === "[") {
      const end = group(code, cursor);
      if (end == null) return null;
      const count = code.slice(cursor + 1, end - 1).trim();
      if (!/^[0-9]$/.test(count)) return null;
      arity = Number(count);
      cursor = space(code, end);
      // An optional default argument has no KaTeX equivalent.
      if (code[cursor] === "[") return null;
    }
  }
  cursor = space(code, cursor);
  if (code[cursor] !== "{") return null;
  const end = group(code, cursor);
  if (end == null) return null;
  return { name: named.name, arity, value: code.slice(cursor + 1, end - 1), end };
}

/** Recognize simple macro definitions in one source text, comments excluded. */
function scanMacros(text) {
  // `provided` names came only from \providecommand: earlier texts keep their own definition.
  /** @type {Record<string, string>} */
  const macros = {}, provided = new Set();
  Object.defineProperty(macros, provided_, { value: provided });
  if (typeof text !== "string" || text.length > maxScannedLength || !text.includes("\\")) return macros;
  // Most keystrokes land in text with no definitions: skip the comment pass then.
  starter.lastIndex = 0;
  if (!starter.test(text)) return macros;
  const code = projectComments(text, "latex").text;
  starter.lastIndex = 0;
  for (let match; (match = starter.exec(code));) {
    const [, keyword, star] = match;
    const at = match.index + match[0].length;
    if (keyword === "DeclareMathOperator") {
      const named = readName(code, at);
      if (!named) continue;
      const cursor = space(code, named.end);
      const end = code[cursor] === "{" ? group(code, cursor) : null;
      if (end == null) continue;
      macros[named.name] = `\\operatorname${star}{${code.slice(cursor + 1, end - 1)}}`;
      starter.lastIndex = end;
      continue;
    }
    const definition = parseDefinition(code, keyword, at);
    if (!definition) continue;
    starter.lastIndex = definition.end;
    // \providecommand and its document form never replace an existing definition.
    if (/^[Pp]rovide/.test(keyword)) {
      if (Object.hasOwn(macros, definition.name)) continue;
      provided.add(definition.name);
    } else provided.delete(definition.name);
    macros[definition.name] = definition.value;
  }
  return macros;
}

/** Stable comparison key for a macro set. */
function katexMacroKey(macros) {
  return JSON.stringify(Object.keys(macros).sort().map(name => [name, macros[name]]));
}

function* includeNames(source) {
  includeCommand.lastIndex = 0;
  let match;
  while ((match = includeCommand.exec(source))) {
    let at = space(source, match.index + match[0].length);
    if (source[at] === "[") {
      const optionEnd = group(source, at);
      if (optionEnd == null) break;
      at = space(source, optionEnd);
      includeCommand.lastIndex = at;
    }
    if (source[at] !== "{") continue;
    const end = group(source, at);
    if (end == null) break;
    yield source.slice(at + 1, end - 1);
    includeCommand.lastIndex = end;
  }
}

/**
 * KaTeX macro definitions for the given sources, in order; later definitions win.
 * Definitions are never executed: bodies are copied verbatim.
 * @param {string[]} texts
 * @returns {Record<string, string>}
 */
export function katexMacros(texts) {
  return createKatexMacros().scan(texts).macros;
}

/** Candidate project paths for each \input, \include, \usepackage or \RequirePackage in a LaTeX main file. */
function includeTargets(mainText, base) {
  return [...includeNames(projectComments(mainText, "latex").text)].flatMap(name => name.split(",")
    .map(name => name.trim()).filter(Boolean).map(name => [base + name, `${base + name}.tex`, `${base + name}.sty`]));
}

/** The first candidate of each include slot that is another project text, read in order. */
function includedTexts(targets, texts, skip) {
  const found = [];
  for (const candidates of targets) {
    const file = candidates.find(candidate => !skip.includes(candidate) && Object.hasOwn(texts, candidate) && typeof texts[candidate] === "string");
    if (file) found.push(texts[file]);
  }
  return found;
}

/** Inclusion commands that pull another project file in; they decide which main file the edited file belongs to. */
const inclusion = /\\(?:input|include|subfile)\s*\{([^{}]*)\}/g;
// Inclusion chains are followed this deep and through this many files; discovery examines this many candidates.
const maxIncludeDepth = 8;
const maxIncludedFiles = 200;
const discoveryLimit = 200;
// Candidate paths per inclusion slot depend only on the text and its path, so they are cached by text identity.
const slotCache = new Map();

/** For each inclusion in a text, the paths it may name: the project root and the including file's directory. */
function inclusionSlots(path, text) {
  const cached = slotCache.get(path);
  if (cached?.text === text) return cached.slots;
  const base = path.slice(0, path.lastIndexOf("/") + 1), slots = [];
  if (typeof text === "string" && text.length <= maxScannedLength && text.includes("\\")) {
    for (const [, name] of projectComments(text, "latex").text.matchAll(inclusion)) {
      const target = name.trim();
      if (target) slots.push([target, `${target}.tex`, base + target, `${base + target}.tex`]);
    }
  }
  if (slotCache.size >= 2000) slotCache.clear();
  slotCache.set(path, { text, slots });
  return slots;
}

/** Project texts that `path` includes directly. Existence is checked at each call, so added files count. */
function includesOf(texts, path) {
  const children = [];
  for (const candidates of inclusionSlots(path, texts[path])) {
    const file = candidates.find(candidate => candidate !== path && Object.hasOwn(texts, candidate) && typeof texts[candidate] === "string");
    if (file) children.push(file);
  }
  return children;
}

/**
 * Memo for the latest snapshot of the project texts: whether a file reaches another, and discovered entries.
 * Each editor keeps its own, and the memo is dropped when any text or path changes.
 */
function createSnapshots() {
  let snapshot = { paths: null, values: null, reach: new Map(), discovered: new Map() };
  return texts => {
    const paths = Object.keys(texts), values = paths.map(path => texts[path]);
    const same = snapshot.paths && snapshot.paths.length === paths.length
      && paths.every((path, i) => path === snapshot.paths[i] && values[i] === snapshot.values[i]);
    if (!same) snapshot = { paths, values, reach: new Map(), discovered: new Map() };
    return snapshot;
  };
}

/** True when `from` includes `target` directly or through a chain of includes, within the depth and file bounds. */
function reaches(texts, from, target, memo) {
  const key = `${from}\n${target}`;
  if (memo.reach.has(key)) return memo.reach.get(key);
  const seen = new Set([from]);
  let frontier = [from], found = false;
  search: for (let depth = 0; depth < maxIncludeDepth && frontier.length; depth++) {
    const next = [];
    for (const path of frontier) for (const child of includesOf(texts, path)) {
      if (child === target) { found = true; break search; }
      if (!seen.has(child) && seen.size < maxIncludedFiles) { seen.add(child); next.push(child); }
    }
    frontier = next;
  }
  memo.reach.set(key, found);
  return found;
}

/** The first text with \begin{document} that includes the edited file, directly or transitively, or null. */
function discoverEntry(texts, main, memo) {
  let examined = 0;
  for (const path of Object.keys(texts)) {
    if (path === main) continue;
    if (++examined > discoveryLimit) break;
    const text = texts[path];
    if (typeof text !== "string" || text.length > maxScannedLength || !text.includes("\\begin{document}")) continue;
    if (reaches(texts, path, main, memo)) return path;
  }
  return null;
}

/**
 * A memoizing macro set for one editor. Texts are rescanned only when they change identity,
 * so typing rescans only the current source.
 * @returns {{scan: (texts: string[]) => {macros: Record<string, string>, key: string},
 *   resolve: (source: string, format: string, getProject?: () => {main: string, entry?: string, texts: Record<string, string>} | null) => {macros: Record<string, string>, key: string}}}
 */
export function createKatexMacros() {
  let scanned = new Map();
  // One-slot memos: include lists of the edited file and of the entry file.
  let linked = { main: null, text: null, targets: [] };
  let linkedEntry = { main: null, text: null, targets: [] };
  const snapshotFor = createSnapshots();
  const linkTargets = (slot, path, text) => {
    if (slot.main !== path || slot.text !== text) {
      const base = path.slice(0, path.lastIndexOf("/") + 1);
      Object.assign(slot, { main: path, text, targets: includeTargets(text, base) });
    }
    return slot.targets;
  };
  // The entry is the declared one when it is another project text that includes the edited file, directly or
  // through includes; otherwise it is discovered. Both answers are memoized until the texts change.
  const entryOf = (texts, main, declared) => {
    const memo = snapshotFor(texts);
    if (typeof declared === "string" && declared !== main && Object.hasOwn(texts, declared) && typeof texts[declared] === "string"
      && reaches(texts, declared, main, memo)) return declared;
    if (!memo.discovered.has(main)) memo.discovered.set(main, discoverEntry(texts, main, memo));
    return memo.discovered.get(main);
  };
  const scan = texts => {
    const next = new Map();
    /** @type {Record<string, string>} */
    const macros = {};
    for (const text of texts) {
      if (typeof text !== "string") continue;
      const found = next.get(text) ?? scanned.get(text) ?? scanMacros(text);
      next.set(text, found);
      for (const [name, value] of Object.entries(found))
        if (!found[provided_]?.has(name) || !Object.hasOwn(macros, name)) macros[name] = value;
    }
    scanned = next;
    return { macros, key: katexMacroKey(macros) };
  };
  return {
    scan,
    /**
     * Macros for the editor source. In LaTeX the project's entry file (declared, or discovered as the
     * file that includes the edited one) and their one-level includes come first, then the edited file's
     * own text and includes, then the source, so each later definition wins.
     */
    resolve(source, format, getProject) {
      const project = format === "latex" ? getProject?.() : null;
      const mainText = project?.main && project.texts && Object.hasOwn(project.texts, project.main) ? project.texts[project.main] : null;
      if (typeof mainText !== "string") return scan([source]);
      const { main, texts } = project;
      const found = [];
      const entry = entryOf(texts, main, project.entry);
      if (entry) {
        const entryText = texts[entry];
        found.push(...includedTexts(linkTargets(linkedEntry, entry, entryText), texts, [main, entry]), entryText);
      }
      found.push(...includedTexts(linkTargets(linked, main, mainText), texts, [main]), mainText, source);
      return scan(found);
    },
  };
}
