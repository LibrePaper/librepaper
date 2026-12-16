// Keep constructs outside the small visual grammar as exact native-source
// blocks. Classification happens on complete lines so command arguments are
// never mistaken for independent commands.
const supportedLatexEnvironments = new Set([
  "figure", "equation", "equation*", "align", "align*",
  "gather", "gather*", "enumerate", "itemize", "abstract", "theorem", "proof", "lemma",
  "proposition", "corollary", "definition", "example", "assumption",

]);
const supportedLatexCommands = new Set([
  "section", "subsection", "subsubsection", "chapter", "textbf", "emph", "textit",
  "cite", "citep", "citet", "citeauthor", "citeyear", "citealt", "citealp",
  "parencite", "textcite", "autocite", "smartcite", "cref", "Cref", "vref", "Vref",
  "label", "ref", "eqref", "pageref", "autoref", "includegraphics", "caption", "centering", "item",
  "begin", "end", "noindent",
  "linewidth", "columnwidth", "tau", "textwidth", "text", "mathrm", "frac", "left", "right",

]);
const supportedTypstCommands = new Set([
  "strong", "emph", "figure", "cite", "ref", "h",
  "assumption", "theorem", "proof", "lemma", "proposition", "corollary",
  "definition", "example", "remark",
]);

function isLatexUnsafe(line) {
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
  for (const m of withoutLegacy.matchAll(/\\([A-Za-z@]+)/g)) {
    if (m[1] === "begin" || m[1] === "end") continue;
    if (!supportedLatexCommands.has(m[1])) return true;
  }
  return false;
}

function isTypstUnsafe(line) {
  for (const m of line.matchAll(/#([A-Za-z_][\w-]*)\b/g)) {
    if (!supportedTypstCommands.has(m[1])) return true;
  }
  return false;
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
