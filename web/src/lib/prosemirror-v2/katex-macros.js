import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";
import { projectComments } from "../prosemirror-shared/comments.js";

const provided_ = Symbol("provided");
// Longer texts are never scanned, so a pathological file cannot stall typing.
const maxScannedLength = 2_000_000;
const space = (source, at) => { while (/\s/.test(source[at] || "")) at++; return at; };
const group = (source, at) => balancedGroupEnd(source, at, source[at], source[at] === "[" ? "]" : "}");
const starter = /\\(newcommand|renewcommand|providecommand|NewDocumentCommand|RenewDocumentCommand|ProvideDocumentCommand|DeclareMathOperator|def)(\*?)(?![A-Za-z@])/g;
const included = /\\(?:input|include|usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{([^{}]*)\}/g;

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
export function katexMacroKey(macros) {
  return JSON.stringify(Object.keys(macros).sort().map(name => [name, macros[name]]));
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
  return [...projectComments(mainText, "latex").text.matchAll(included)].flatMap(match => match[1].split(",")
    .map(name => name.trim()).filter(Boolean).map(name => [base + name, `${base + name}.tex`, `${base + name}.sty`]));
}

/** Only \input and \include, for finding the entry file that pulls the edited file in. */
const inputs = /\\(?:input|include)\s*(?:\[[^\]]*\]\s*)?\{([^{}]*)\}/g;
// Discovery examines no more than this many project files, so a large project cannot stall typing.
const discoveryLimit = 200;

/** The first candidate of each include slot that is another project text, read in order. */
function includedTexts(targets, texts, skip) {
  const found = [];
  for (const candidates of targets) {
    const file = candidates.find(candidate => !skip.includes(candidate) && Object.hasOwn(texts, candidate) && typeof texts[candidate] === "string");
    if (file) found.push(texts[file]);
  }
  return found;
}

/** The first text with \begin{document} that \input's or \include's the edited file, or null. */
function discoverEntry(texts, main) {
  const bare = main.replace(/\.tex$/, "");
  let examined = 0;
  for (const path of Object.keys(texts)) {
    if (path === main) continue;
    if (++examined > discoveryLimit) break;
    const text = texts[path];
    if (typeof text !== "string" || text.length > maxScannedLength || !text.includes("\\begin{document}")) continue;
    const base = path.slice(0, path.lastIndexOf("/") + 1);
    for (const [, names] of projectComments(text, "latex").text.matchAll(inputs))
      if (names.split(",").some(name => [main, bare].includes(base + name.trim()))) return path;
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
  // One-slot memos: include lists of the edited file and of the entry file, and the discovered entry.
  let linked = { main: null, text: null, targets: [] };
  let linkedEntry = { main: null, text: null, targets: [] };
  let discovered = { main: null, paths: null, values: null, entry: null };
  const linkTargets = (slot, path, text) => {
    if (slot.main !== path || slot.text !== text) {
      const base = path.slice(0, path.lastIndexOf("/") + 1);
      Object.assign(slot, { main: path, text, targets: includeTargets(text, base) });
    }
    return slot.targets;
  };
  // The entry is the declared one when it is another project text; otherwise it is discovered, memoized until the texts change.
  const entryOf = (texts, main, declared) => {
    if (typeof declared === "string" && declared !== main && Object.hasOwn(texts, declared) && typeof texts[declared] === "string") return declared;
    const paths = Object.keys(texts), values = paths.map(path => texts[path]);
    const same = discovered.main === main && discovered.paths?.length === paths.length
      && paths.every((path, i) => path === discovered.paths[i] && values[i] === discovered.values[i]);
    if (!same) Object.assign(discovered, { main, paths, values, entry: discoverEntry(texts, main) });
    return discovered.entry;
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
