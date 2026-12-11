// External tokenizers for the LaTeX grammar.
//
// What a character means depends on where the parser is, so these ask the
// parser what it could shift (stack.canShift) instead of tracking state of
// their own. That makes them "contextual" in Lezer's terms. Anything read from
// the input through peek or advance is remembered as lookahead, so incremental
// reparsing stays correct.
import { ExternalTokenizer, ContextTracker } from "@lezer/lr";
import {
  ControlSequence, ControlSymbol, SectionName, BeginKw, MathBeginKw, VerbBeginKw,
  ListingBeginKw, EndKw, Verb, ParenOpen, ParenClose, BracketOpen, BracketClose,
  DollarOpen, DollarClose, DisplayDollar, StrayDollar, OptOpen, OptClose, Text,
  VerbBody, EnvName, Environment, MathEnvironment, InnerEnvironment, VerbatimEnvironment, OpenBrace, CloseBrace, ImplicitClose, UrlArg, Ligature, Tie, OpenBracket, CloseBracket,
  ChunkOpen, ChunkBody, ChunkClose,
} from "./parser.terms.js";

const BACKSLASH = 92, PERCENT = 37, DOLLAR = 36, LBRACE = 123, RBRACE = 125;
const LBRACKET = 91, RBRACKET = 93, NEWLINE = 10, STAR = 42, SPACE = 32, TAB = 9;
const LESS = 60, GREATER = 62, EQUALS = 61, AT = 64, CR = 13;
const TILDE = 126, BACKTICK = 96, QUOTE = 39, HYPHEN = 45;

const SECTIONS = new Set([
  "part", "chapter", "section", "subsection", "subsubsection", "paragraph", "subparagraph",
]);
const MATH_ENVS = new Set([
  "equation", "align", "gather", "multline", "flalign", "alignat", "displaymath", "math", "eqnarray",
]);
// Environments whose body is opaque. The second set takes options first.
// Not `example`: verbatim in the R Journal style, but an ordinary theorem-like
// environment with math in most documents. An R Journal `$` stops at its \end.
export const VERBATIM_ENVS = new Set([
  "verbatim", "comment", "CodeInput", "CodeOutput", "Sinput", "Soutput", "Scode", "filecontents",
]);
export const LISTING_ENVS = new Set(["lstlisting", "minted", "Verbatim", "BVerbatim", "LVerbatim", "Highlighting"]);


// The names of the environments that are open at the parser's position, innermost last, so that an
// \end{name} can be told from the end of an outer environment. `mode` remembers whether the \begin or
// \end keyword was just shifted, so the EnvName that follows is a push or not. An environment is popped
// when its rule is reduced, however it was closed (EndEnv or ImplicitClose).
const BEGIN_KEYWORDS = new Set([BeginKw, MathBeginKw, VerbBeginKw, ListingBeginKw]);
const ENVIRONMENT_RULES = new Set([Environment, MathEnvironment, InnerEnvironment, VerbatimEnvironment]);
const NO_ENVIRONMENTS = { names: [], mode: 0 };

export const trackEnvironments = new ContextTracker({
  start: NO_ENVIRONMENTS,
  shift(context, term, stack, input) {
    if (BEGIN_KEYWORDS.has(term)) return { names: context.names, mode: 1 };
    if (term === EndKw) return { names: context.names, mode: 2 };
    if (term === EnvName && context.mode) {
      if (context.mode === 2) return { names: context.names, mode: 0 };
      let name = "";
      for (let i = 0; i < 60; i++) {
        const ch = input.peek(i);
        if (ch < 0 || ch === RBRACE || ch === LBRACE || ch === BACKSLASH || ch === NEWLINE || ch === PERCENT) break;
        name += String.fromCharCode(ch);
      }
      return { names: [...context.names, name.trim()], mode: 0 };
    }
    return context;
  },
  reduce(context, term) {
    return ENVIRONMENT_RULES.has(term) && context.names.length
      ? { names: context.names.slice(0, -1), mode: 0 } : context;
  },
  hash(context) {
    let h = context.mode;
    for (const name of context.names) for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
    return h * 31 + context.names.length;
  },
});

const MATH_DELIMITERS = { 40: ParenOpen, 41: ParenClose, 91: BracketOpen, 93: BracketClose };

/** A letter or an at sign: the characters of a control word, as in \makeatletter names. */
function isLetter(ch) {
  return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 64;
}

/** True when the input is at a newline that starts a blank line (a paragraph break). */
function atParagraphBreak(input) {
  if (input.next !== NEWLINE) return false;
  let i = 1;
  for (let ch = input.peek(i); ch === SPACE || ch === TAB; ch = input.peek(++i));
  return input.peek(i) === NEWLINE;
}

/**
 * Whether the parser is inside $...$, \(...\), $$...$$ or \[...\] (not a
 * math environment or a group within one). Only there can a formula close.
 */
function inDelimitedMath(stack) {
  return stack.canShift(DollarClose) || stack.canShift(ParenClose) || stack.canShift(BracketClose) ||
    (stack.canShift(DisplayDollar) && stack.canShift(StrayDollar));
}

/** The environment name in `{name}` starting at offset, or null. */
function braceName(input, offset) {
  if (input.peek(offset) !== LBRACE) return null;
  let name = "";
  for (let i = offset + 1; i < offset + 60; i++) {
    const ch = input.peek(i);
    if (ch === RBRACE) return name;
    if (ch < 0 || ch === NEWLINE || ch === LBRACE || ch === BACKSLASH) return null;
    name += String.fromCharCode(ch);
  }
  return null;
}

/** The number of spaces or tabs at offset when a `{` follows them, else 0. */
function spacesToBrace(input, offset) {
  let gap = 0;
  while (input.peek(offset + gap) === SPACE || input.peek(offset + gap) === TAB) gap++;
  return gap && input.peek(offset + gap) === LBRACE ? gap : 0;
}

/** Pick the first token the parser can shift, or fall back. */
function firstShiftable(stack, candidates, fallback) {
  for (const term of candidates) if (stack.canShift(term)) return term;
  return fallback;
}

function controlToken(input, stack) {
  const next = input.peek(1);
  // A lone backslash at the end of the input.
  if (next < 0) return input.acceptToken(ControlSymbol, 1);

  if (!isLetter(next)) {
    // \( and \[ open math anywhere text is allowed; \) and \] only close.
    // Where they do not fit (a stray \) in text), they are plain control symbols.
    const delimiter = MATH_DELIMITERS[next];
    if (delimiter && stack.canShift(delimiter)) return input.acceptToken(delimiter, 2);
    // Keep a surrogate pair together.
    const width = next >= 0xd800 && next <= 0xdbff ? 3 : 2;
    return input.acceptToken(ControlSymbol, width);
  }

  let len = 2;
  while (isLetter(input.peek(len))) len++;
  const word = input.read(input.pos + 1, input.pos + len);

  // `\begin {name}` is valid too: the keyword token takes the spaces before the brace.
  const keyword = word === "begin" || word === "end" ? len + spacesToBrace(input, len) : len;
  if (word === "begin") {
    const name = braceName(input, keyword);
    let candidates = [BeginKw];
    if (name !== null) {
      const bare = name.trim().replace(/\*$/, "");
      if (MATH_ENVS.has(bare)) candidates = [MathBeginKw, BeginKw];
      else if (VERBATIM_ENVS.has(bare)) candidates = [VerbBeginKw, BeginKw];
      else if (LISTING_ENVS.has(bare)) candidates = [ListingBeginKw, BeginKw];
    }
    const term = firstShiftable(stack, candidates, ControlSequence);
    return input.acceptToken(term, term === ControlSequence ? len : keyword);
  }
  if (word === "end") {
    const open = stack.context?.names ?? [];
    const target = braceName(input, keyword)?.trim();
    if (target !== undefined && open.includes(target)) {
      // An \end that names an open environment. It is that environment's own end when the innermost
      // open construct is that environment; otherwise it first ends, one at a time, whatever was
      // opened since and never closed (an inner environment, math, a group, an optional argument).
      if (target === open[open.length - 1] && stack.canShift(EndKw)) return input.acceptToken(EndKw, keyword);
      if (stack.canShift(ImplicitClose)) return input.acceptToken(ImplicitClose, 0);
    }
    if (stack.canShift(EndKw)) return input.acceptToken(EndKw, keyword);
    // An \end that names nothing open closes unclosed math or an optional argument here, but a
    // group keeps it as a plain control word.
    if (!stack.canShift(CloseBrace) && stack.canShift(ImplicitClose)) return input.acceptToken(ImplicitClose, 0);
    return input.acceptToken(ControlSequence, len);
  }
  if (word === "verb" || word === "Verb") {
    // \verb<delim>...<delim>, or \verb*<delim>...<delim>, on one line.
    let i = len;
    if (input.peek(i) === STAR) i++;
    const delim = input.peek(i);
    if (delim >= 0 && delim !== NEWLINE && delim !== SPACE && delim !== TAB && delim !== STAR) {
      i++;
      while (input.peek(i) >= 0 && input.peek(i) !== delim && input.peek(i) !== NEWLINE) i++;
      if (input.peek(i) === delim) i++;
      return input.acceptToken(Verb, i);
    }
  }
  if (word === "lstinline" || word === "mintinline") {
    // One opaque Verb token: \lstinline[opts]<delim>...<delim>, \lstinline[opts]{...},
    // and \mintinline[opts]{lang}<delim>...<delim> or {...}. Only a closed one is a Verb.
    const end = inlineCodeEnd(input, len, word === "mintinline");
    if (end > 0) return input.acceptToken(Verb, end);
  }
  if (SECTIONS.has(word)) {
    // A heading cannot sit inside a formula: an unclosed one ends before it.
    if (inDelimitedMath(stack) && stack.canShift(ImplicitClose)) return input.acceptToken(ImplicitClose, 0);
    return input.acceptToken(SectionName, input.peek(len) === STAR ? len + 1 : len);
  }
  return input.acceptToken(ControlSequence, len);
}

/** Offset just past the balanced {...} that opens at offset i, or -1. */
function braceEnd(input, i) {
  if (input.peek(i) !== LBRACE) return -1;
  let depth = 0;
  for (let k = i; k < i + 20000; k++) {
    const ch = input.peek(k);
    if (ch < 0) return -1;
    if (ch === BACKSLASH) k++;
    else if (ch === LBRACE) depth++;
    else if (ch === RBRACE && --depth === 0) return k + 1;
  }
  return -1;
}

/**
 * Offset just past an inline code span that starts after the command name (at
 * offset `len`): an optional [..] on the line, for mintinline a {language}, then
 * either a balanced {..} or a delimited span on one line. -1 when it is not closed.
 */
function inlineCodeEnd(input, len, minted) {
  let i = len;
  if (input.peek(i) === LBRACKET) {
    let k = i + 1;
    while (input.peek(k) >= 0 && input.peek(k) !== RBRACKET && input.peek(k) !== NEWLINE) k++;
    if (input.peek(k) !== RBRACKET) return -1;
    i = k + 1;
  }
  if (minted) {
    i = braceEnd(input, i);
    if (i < 0) return -1;
  }
  if (input.peek(i) === LBRACE) return braceEnd(input, i);
  const delim = input.peek(i);
  const letter = (delim >= 65 && delim <= 90) || (delim >= 97 && delim <= 122);
  if (delim < 0 || delim === NEWLINE || delim === SPACE || delim === TAB || letter) return -1;
  for (let k = i + 1; input.peek(k) >= 0 && input.peek(k) !== NEWLINE; k++) {
    if (input.peek(k) === delim) return k + 1;
  }
  return -1;
}

/**
 * A ligature, a tie or a square bracket in text mode (where a Ligature can be
 * shifted; math keeps these characters inside Text). Returns whether it
 * accepted a token.
 */
function textMarkToken(input, stack) {
  const ch = input.next;
  if (ch === TILDE) return input.acceptToken(Tie, 1), true;
  if (ch === BACKTICK || ch === QUOTE) return input.acceptToken(Ligature, input.peek(1) === ch ? 2 : 1), true;
  if (ch === HYPHEN && input.peek(1) === HYPHEN) return input.acceptToken(Ligature, input.peek(2) === HYPHEN ? 3 : 2), true;
  if (ch === LBRACKET && stack.canShift(OpenBracket)) return input.acceptToken(OpenBracket, 1), true;
  if (ch === RBRACKET && stack.canShift(CloseBracket)) return input.acceptToken(CloseBracket, 1), true;
  return false;
}

/** True at a character that ends a run of text in text mode. */
function textMark(input) {
  const ch = input.next;
  return ch === TILDE || ch === BACKTICK || ch === QUOTE || ch === LBRACKET || ch === RBRACKET ||
    (ch === HYPHEN && input.peek(1) === HYPHEN);
}

function dollarToken(input, stack) {
  if (input.peek(1) === DOLLAR && stack.canShift(DisplayDollar)) {
    return input.acceptToken(DisplayDollar, 2);
  }
  // Inside $...$ a dollar closes; elsewhere in text it opens. Inside other
  // math (\[ ... \], $$ ... $$, a group in math) it is just a character.
  const term = firstShiftable(stack, [DollarClose, DollarOpen, StrayDollar], 0);
  if (term) input.acceptToken(term, 1);
}

/**
 * The braced argument of \url or \href, where % and # are literal. It is one
 * opaque token, so a % does not start a comment. The control word is read back
 * from the input because the tokenizer keeps no state.
 */
function urlToken(input, stack) {
  if (!stack.canShift(UrlArg)) return;
  const before = input.read(Math.max(0, input.pos - 5), input.pos);
  if (!before.endsWith("\\url") && !before.endsWith("\\href")) return;
  let depth = 0;
  for (let i = 0; ; i++) {
    const ch = input.peek(i);
    if (ch < 0 || ch === NEWLINE) return;
    if (ch === LBRACE) depth++;
    else if (ch === RBRACE && --depth === 0) return input.acceptToken(UrlArg, i + 1);
  }
}

function textToken(input, stack) {
  if (!stack.canShift(Text)) return;
  const closeBracket = stack.canShift(OptClose);
  // Inline math ends at a blank line, as it does in TeX, so one stray `$`
  // does not turn the rest of the document into math.
  // Display math ($$ and \[) ends there too, with a zero-length ImplicitClose.
  const inlineClose = stack.canShift(DollarClose) ? DollarClose
    : stack.canShift(ParenClose) ? ParenClose
      : inDelimitedMath(stack) && stack.canShift(ImplicitClose) ? ImplicitClose : 0;
  if (inlineClose && atParagraphBreak(input)) return input.acceptToken(inlineClose, 0);
  // An optional argument never spans a blank line either.
  if (closeBracket && atParagraphBreak(input)) return input.acceptToken(ImplicitClose, 0);

  const textMode = stack.canShift(Ligature);
  const chunkAllowed = stack.canShift(ChunkOpen);
  if (textMode && textMarkToken(input, stack)) return;

  let length = 0;
  for (let ch = input.next; ch >= 0; ch = input.next) {
    if (textMode && textMark(input)) break;
    if (ch === BACKSLASH || ch === PERCENT || ch === DOLLAR || ch === LBRACE || ch === RBRACE) break;
    if (ch === RBRACKET && closeBracket) break;
    if ((inlineClose || closeBracket) && ch === NEWLINE && atParagraphBreak(input)) break;
    input.advance();
    length++;
    // A knitr chunk header starts the next line: end the text so the chunk token can begin there.
    if (ch === NEWLINE && chunkAllowed && chunkHeaderEnd(input) >= 0) break;
  }
  if (length) input.acceptToken(Text);
}

/**
 * The offset of the end of the line (its newline, or the end of the input) when the line at
 * `offset` is a knitr chunk header, `^\s*<<(.*)>>=.*$`, else -1.
 */
function chunkHeaderEnd(input, offset = 0) {
  let i = offset;
  while (input.peek(i) === SPACE || input.peek(i) === TAB) i++;
  if (input.peek(i) !== LESS || input.peek(i + 1) !== LESS) return -1;
  i += 2;
  let found = false;
  for (let ch = input.peek(i); ch >= 0 && ch !== NEWLINE; ch = input.peek(++i)) {
    if (ch === GREATER && input.peek(i + 1) === GREATER && input.peek(i + 2) === EQUALS) found = true;
  }
  return found ? i : -1;
}

/** Whether the line at `offset` closes a chunk, `^\s*@\s*(%.*)?$`. */
function chunkCloserAt(input, offset) {
  let i = offset;
  while (input.peek(i) === SPACE || input.peek(i) === TAB) i++;
  if (input.peek(i) !== AT) return false;
  i++;
  while (input.peek(i) === SPACE || input.peek(i) === TAB || input.peek(i) === CR) i++;
  const ch = input.peek(i);
  return ch < 0 || ch === NEWLINE || ch === PERCENT;
}

/** True when the input position starts a line. */
function atLineStart(input) {
  return input.pos === 0 || input.read(input.pos - 1, input.pos) === "\n";
}

/**
 * The parts of a knitr chunk (an .Rnw file): the header line, the body (from the newline after
 * the header through the newline before the closing line, or to the end of the input), and the
 * closing `@` line. Nothing in between is read as LaTeX.
 */
export const chunkTokens = new ExternalTokenizer((input, stack) => {
  const ch = input.next;
  if (stack.canShift(ChunkBody) && ch === NEWLINE) {
    let length = 0;
    for (;;) {
      input.advance();
      length++;
      if (chunkCloserAt(input, 0)) break;
      while (input.next >= 0 && input.next !== NEWLINE) { input.advance(); length++; }
      if (input.next < 0) break;
    }
    return input.acceptToken(ChunkBody, length);
  }
  if (stack.canShift(ChunkClose) && !stack.canShift(ChunkOpen) && chunkCloserAt(input, 0)) {
    let length = 0;
    while (input.next >= 0 && input.next !== NEWLINE) { input.advance(); length++; }
    return input.acceptToken(ChunkClose, length);
  }
  if (stack.canShift(ChunkOpen) && (ch === LESS || ch === SPACE || ch === TAB) && atLineStart(input)) {
    const end = chunkHeaderEnd(input);
    if (end >= 0) input.acceptToken(ChunkOpen, end);
  }
}, { contextual: true });

/** Everything except verbatim bodies, comments and braces. */
export const latexTokens = new ExternalTokenizer((input, stack) => {
  const ch = input.next;
  // At the end of the input, close whatever is still open.
  if (ch < 0) return stack.canShift(ImplicitClose) ? input.acceptToken(ImplicitClose, 0) : undefined;
  if (ch === PERCENT) return; // Comment is a grammar token
  if (ch === LBRACE) return urlToken(input, stack); // otherwise OpenBrace is a grammar token
  if (ch === BACKSLASH) return controlToken(input, stack);
  if (ch === DOLLAR) return dollarToken(input, stack);
  if (ch === RBRACE) {
    if (stack.canShift(CloseBrace)) return;
    // This } belongs to an enclosing group, so whatever is open here (an
    // environment, math, an optional argument) was never closed: end it.
    if (stack.canShift(ImplicitClose)) return input.acceptToken(ImplicitClose, 0);
    // An unbalanced } is plain text.
    if (stack.canShift(Text)) {
      input.advance();
      input.acceptToken(Text);
    }
    return;
  }
  // An optional argument opens only directly after a command or \begin{...}.
  if (ch === LBRACKET && stack.canShift(OptOpen)) {
    input.advance();
    return input.acceptToken(OptOpen);
  }
  if (ch === RBRACKET && stack.canShift(OptClose)) {
    input.advance();
    return input.acceptToken(OptClose);
  }
  textToken(input, stack);
}, { contextual: true });

/** The name of the verbatim environment whose \begin{...} precedes the input position. */
function openEnvironment(input) {
  const text = input.read(Math.max(0, input.pos - 4000), input.pos);
  let found = null;
  for (const match of text.matchAll(/\\begin[ \t]*\{([^{}\n]*)\}/g)) found = match[1];
  return found;
}

/** True when the input continues with `marker`. */
function matches(input, marker) {
  for (let i = 0; i < marker.length; i++) if (input.peek(i) !== marker.charCodeAt(i)) return false;
  return true;
}

/** The body of a verbatim-like environment: everything up to its own \end{name}. */
export const verbatimBody = new ExternalTokenizer((input, stack) => {
  if (!stack.canShift(VerbBody)) return;
  // The options of lstlisting and the language group of minted come first.
  if (input.next === LBRACKET && stack.canShift(OptOpen)) return;
  if (input.next === LBRACE && stack.canShift(OpenBrace)) return;
  const name = openEnvironment(input);
  if (name === null) return;
  const marker = `\\end{${name}}`;
  let length = 0;
  while (input.next >= 0) {
    if (input.next === BACKSLASH && matches(input, marker)) break;
    input.advance();
    length++;
  }
  if (length) input.acceptToken(VerbBody);
}, { contextual: true });
