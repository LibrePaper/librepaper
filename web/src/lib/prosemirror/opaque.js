import { scanUnknownInline, supportedLatexCommands, supportedTypstCommands } from "./inline-scanner.js";

// Keep constructs outside the small visual grammar as exact native-source
// blocks. Classification happens on complete lines so command arguments are
// never mistaken for independent commands.
const supportedLatexEnvironments = new Set([
  "figure", "equation", "equation*", "align", "align*",
  "gather", "gather*", "enumerate", "itemize", "abstract", "theorem", "proof", "lemma",
  "proposition", "corollary", "definition", "example", "assumption",

]);
function isLatexUnsafe(line) {
  line = line.replace(/(?<!\\)%[^\n]*$/, "");
  const env = /\\begin\s*\{([^}]+)\}/.exec(line);
  if (env && !supportedLatexEnvironments.has(env[1])) return true;
  // Protect only the five simple legacy font groups. Nested braces remain
  // ambiguous and therefore stay in a source block.
  // Commands inside math are package syntax, not prose macros. Keep inline
  // formulae editable even when they contain commands outside our text parser.
  const outsideMath = line
    .replace(/\$\$?[\s\S]*?\$\$?/g, " ")
    .replace(/\\\([\s\S]*?\\\)/g, " ")
    .replace(/\\\[[\s\S]*?\\\]/g, " ");
  const withoutLegacy = outsideMath.replace(/\{\\(?:bf|it|em|bfseries|itshape)\s+([^{}]*)\}/g, " ");
  if (withoutLegacy !== outsideMath && /\{\\(?:bf|it|em|bfseries|itshape)\s+[^{}]*\{/.test(outsideMath)) return true;
  let unsupported = false;
  for (const m of withoutLegacy.matchAll(/\\([A-Za-z@]+)/g)) {
    if (m[1] === "begin" || m[1] === "end") continue;
    if (!supportedLatexCommands.has(m[1])) unsupported = true;
  }
  if (!unsupported) return false;
  const tokens = scanUnknownInline(line, "latex", supportedLatexCommands);
  if (!tokens.length) return true;
  let remainder = line;
  for (const token of [...tokens].reverse()) remainder = remainder.slice(0, token.from) + remainder.slice(token.to);
  return !/[\p{L}\p{N}]/u.test(remainder);
}

function isTypstUnsafe(line) {
  if (/^\s*#(?:set|show|let|for|import|include)\b/.test(line)) return true;
  line = line.replace(/(?<!\\)\/\/[^\n]*$/, "");
  const unknown = [...line.matchAll(/(?<!\\)#([A-Za-z_][\w-]*)\b/g)].some(m => !supportedTypstCommands.has(m[1]));
  if (!unknown) return false;
  const tokens = scanUnknownInline(line, "typst", supportedTypstCommands);
  if (!tokens.length) return true;
  let remainder = line;
  for (const token of [...tokens].reverse()) remainder = remainder.slice(0, token.from) + remainder.slice(token.to);
  return !/[\p{L}\p{N}]/u.test(remainder);
}

function splitLines(source) {
  return source.match(/[^\n]*\n|[^\n]+$/g) || [];
}

export function protect(source, format) {
  if (format !== "latex" && format !== "typst") throw new Error(`Unsupported format ${format}`);
  const lines = splitLines(source);
  const chunks = [];
  const append = (raw, text) => {
    const last = chunks.at(-1);
    if (last && (!text.trim() || (!raw && !last.raw))) last.text += text;
    else chunks.push({ raw, text });
  };
  for (let i = 0; i < lines.length; i++) {
    let text = lines[i];
    const latex = format === "latex";
    const env = latex && /^\s*\\begin\{([^}]+)\}/.exec(text)?.[1];
    if (env) {
      const end = "\\end{" + env + "}";
      while (!text.includes(end) && i + 1 < lines.length) text += lines[++i];
      const math = /^(equation|align|gather)\*?$/.test(env);
      append(!text.includes(end) || !supportedLatexEnvironments.has(env) ||
        (!math && isLatexUnsafe(text)), text);
      continue;
    }
    // Consume multiline arguments as one unit. Never interpret their body as
    // a new top-level section, even when it contains blank lines.
    if (latex ? /\\[A-Za-z@]+/.test(text) : /#\w/.test(text)) {
      const balance = line => {
        const code = line.replace(/\\./g, "").replace(/"[^"]*"/g, "");
        return (code.match(latex ? /\{/g : /[({\[]/g)?.length || 0) -
          (code.match(latex ? /\}/g : /[)}\]]/g)?.length || 0);
      };
      let depth = balance(text);
      while (depth > 0 && i + 1 < lines.length) {
        const more = lines[++i];
        text += more;
        depth += balance(more);
      }
      append(depth !== 0 || (latex ? isLatexUnsafe(text) : isTypstUnsafe(text)), text);
    } else append(false, text);
  }
  return chunks;
}
