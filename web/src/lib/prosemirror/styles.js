import { isAuthorNote, scanLatexAuthorNotes } from "./latex-author-notes.js";
import { scanTypstLiteralLayout } from "./typst-literal-layout.js";
import { markupGroupEnd } from "./typst-content-calls.js";
import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";

const safeLength = value => /^(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|rem|px|%)$/.test(value);
const safeColor = value => /^(?:#[\da-f]{3,8}|[a-z]{1,24}|(?:rgb|hsl)a?\([\d.% ,+-]+\))$/i.test(value);
const safeFont = value => /^[\w -]{1,64}$/.test(value);
const safeWeight = value => /^(?:normal|bold|light|medium|[1-9]00)$/.test(value);
const safeLanguage = value => /^(?:[A-Za-z]{2,8})(?:-[A-Za-z0-9]{1,8})*$/.test(value);
const latexColorNames = new Set(["black", "white", "red", "green", "blue", "cyan", "magenta", "yellow", "gray", "orange", "violet", "purple", "brown"]);
function latexBoxColor(value) {
  if (latexColorNames.has(value) || /^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i.test(value || "")) return value;
  const mix = /^([a-z]+)!(\d{1,3})$/.exec(value || "");
  if (mix && latexColorNames.has(mix[1]) && Number(mix[2]) <= 100) return `color-mix(in srgb, ${mix[1]} ${mix[2]}%, white)`;
  return "";
}

function splitArguments(args) {
  const parts = [];
  let start = 0, depth = 0, quote = null, escaped = false;
  for (let i = 0; i < args.length; i++) {
    const char = args[i];
    if (escaped) { escaped = false; continue; }
    if (char === "\\") { escaped = true; continue; }
    if (quote) { if (char === quote) quote = null; continue; }
    if (char === "\"" || char === "'") { quote = char; continue; }
    if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (char === "," && depth === 0) { parts.push(args.slice(start, i)); start = i + 1; }
  }
  parts.push(args.slice(start));
  return parts;
}

const namedValue = part => /^\s*([\w-]+)\s*:\s*(.*?)\s*$/.exec(part);
const unquote = value => value.replace(/^(['"])(.*)\1$/, "$2");

export function safeTextLang(args) {
  for (const part of splitArguments(String(args || ""))) {
    const match = namedValue(part);
    if (match?.[1] !== "lang") continue;
    const value = unquote(match[2]);
    return safeLanguage(value) ? value : "";
  }
  return "";
}

export function safeTextStyle(args) {
  const style = {};
  if (safeLength(args.trim())) style.fontSize = args.trim();
  for (const part of splitArguments(String(args || ""))) {
    const match = namedValue(part);
    if (!match) {
      const value = part.trim();
      if (!style.fontSize && safeLength(value)) style.fontSize = value;
      else if (!style.color && safeColor(value)) style.color = value;
      continue;
    }
    let value = unquote(match[2]);
    value = /^rgb\(\s*['"](#[\da-f]{3,8})['"]\s*\)$/i.exec(value)?.[1] || value;
    if (match[1] === "size" && safeLength(value)) style.fontSize = value;
    else if (match[1] === "fill" && safeColor(value)) style.color = value;
    else if (match[1] === "weight" && safeWeight(value)) style.fontWeight = value;
    else if (match[1] === "style" && /^(?:normal|italic|oblique)$/.test(value)) style.fontStyle = value;
    else if (match[1] === "font" && safeFont(value)) style.fontFamily = value;
    else if (match[1] === "tracking" && safeLength(value)) style.letterSpacing = value;
    else if (match[1] === "kerning" && /^(?:true|false)$/.test(value)) style.fontKerning = value === "true" ? "normal" : "none";
  }
  return style;
}

/** Safe local aliases made with text.with, keyed by their declaration name. */
export function typstTextWithAliases(source) {
  const aliases = new Map();
  const declaration = /(^|\n)[ \t]*#let\s+([A-Za-z_][\w-]*)\s*=\s*text\.with\s*\(/g;
  for (const match of source.matchAll(declaration)) {
    const open = match.index + match[0].lastIndexOf("(");
    const end = balancedGroupEnd(source, open, "(", ")");
    if (end == null) continue;
    const args = source.slice(open + 1, end - 1).trim();
    if (!args || !Object.keys(safeTextStyle(args)).length) continue;
    if (!/^[ \t]*(?:\r?\n|$)/.test(source.slice(end))) continue;
    aliases.set(match[2], args);
  }
  return aliases;
}

/** @type {Record<string, import("prosemirror-model").MarkSpec>} */
export const styleMarkSpecs = {
  code: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" } }, toDOM: () => ["code", { class: "pm-code" }, 0] },
  underline: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null }, variant: { default: null } }, toDOM: mark => ["span", { class: "pm-underline", ...(mark.attrs.variant ? { "data-variant": mark.attrs.variant } : {}) }, 0] },
  strike: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null }, variant: { default: null } }, toDOM: mark => ["span", { class: "pm-strike", ...(mark.attrs.variant ? { "data-variant": mark.attrs.variant } : {}) }, 0] },
  smallcaps: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null } }, toDOM: () => ["span", { class: "pm-smallcaps" }, 0] },
  overline: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null } }, toDOM: () => ["span", { class: "pm-typst-overline" }, 0] },
  typst_upper: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null } }, toDOM: () => ["span", { class: "pm-typst-upper" }, 0] },
  typst_lower: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null } }, toDOM: () => ["span", { class: "pm-typst-lower" }, 0] },
  typst_strong_delta: {
    attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null }, delta: { default: 300 } },
    toDOM(mark) {
      const weight = Math.max(1, Math.min(1000, 400 + Number(mark.attrs.delta || 0)));
      return ["span", { class: "pm-typst-strong-delta", style: `font-weight:${weight}` }, 0];
    },
  },
  highlight: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" } }, toDOM: () => ["mark", { class: "pm-highlight" }, 0] },
  subscript: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" } }, toDOM: () => ["sub", 0] },
  superscript: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" } }, toDOM: () => ["sup", 0] },
  span: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null }, attributes: { default: "" } }, toDOM: () => ["span", { class: "pm-span" }, 0] },
  roman: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" } }, toDOM: () => ["span", { class: "pm-roman" }, 0] },
  normal: { attrs: { emptyPolicy: { default: null }, variant: { default: null }, sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null } }, toDOM: mark => ["span", { class: "pm-normal", ...(mark.attrs.variant?.startsWith("epigraph-") ? { style: mark.attrs.variant === "epigraph-author" ? "display:block;text-align:end" : "display:block" } : {}) }, 0] },
  sans: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" } }, toDOM: () => ["span", { class: "pm-sans" }, 0] },
  slanted: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" } }, toDOM: () => ["span", { class: "pm-slanted" }, 0] },
  upright: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" } }, toDOM: () => ["span", { class: "pm-upright" }, 0] },
  medium: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" } }, toDOM: () => ["span", { class: "pm-medium" }, 0] },
  enquote: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null } }, toDOM: () => ["q", { class: "pm-enquote" }, 0] },
  typst_quote: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null } }, toDOM: () => ["span", { class: "pm-typst-inline-quote" }, 0] },
  beamer_overlay: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null } }, toDOM: () => ["span", { class: "pm-beamer-overlay" }, 0] },
  latex_declaration_group: {
    attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null }, variant: { default: "raggedright" } },
    toDOM(mark) {
      const variant = mark.attrs.variant;
      return ["span", { style: `${variant.includes("bold") ? "font-weight:bold;" : ""}${variant.includes("italic") ? "font-style:italic;" : ""}` }, 0];
    },
  },
  text_style: {
    attrs: { emptyPolicy: { default: null }, sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null }, args: { default: "" } },
    toDOM(mark) {
      const style = safeTextStyle(mark.attrs.args);
      const authorNote = isAuthorNote(mark);
      if (authorNote) { style.textDecorationLine = "underline"; style.textDecorationStyle = "dotted"; }
      return ["span", { class: `pm-text-style${authorNote ? " pm-author-note" : ""}`, lang: safeTextLang(mark.attrs.args) || undefined, style: Object.entries(style).map(([key, value]) => `${key.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}:${value}`).join(";") }, 0];
    },
  },
  box: {
    attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null }, args: { default: "" } },
    toDOM: () => ["span", { class: "pm-typst-box" }, 0],
  },
  latex_box: {
    attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null }, variant: { default: "fbox" }, args: { default: "[]" } },
    toDOM(mark) {
      const attrs = { class: `pm-latex-box pm-latex-${mark.attrs.variant}` };
      let args = [];
      try { args = JSON.parse(mark.attrs.args || "[]"); } catch { /* Preserve malformed options without styling them. */ }
      const style = [];
      if (mark.attrs.variant === "fbox") style.push("display:inline-block", "border:1px solid currentColor", "padding:0 .15em");
      if (mark.attrs.variant === "framebox") {
        const width = /^(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|rem|px)$/.test(args[0] || "") ? args[0] : "";
        const align = ({ l: "flex-start", c: "center", r: "flex-end", s: "stretch" })[args[1]] || "center";
        style.push("display:inline-flex", "box-sizing:border-box", "max-width:100%", "border:1px solid currentColor", "padding:0 .15em", "vertical-align:middle", "overflow-wrap:anywhere", `justify-content:${align}`);
        if (width) style.push(`min-width:min(100%, ${width})`);
      }
      if (mark.attrs.variant === "colorbox" || mark.attrs.variant === "fcolorbox") {
        const [borderColor, fillColor] = mark.attrs.variant === "colorbox" ? ["", args[0]] : args;
        const border = latexBoxColor(borderColor), fill = latexBoxColor(fillColor);
        style.push("display:inline-block", "padding:0 .15em");
        if (mark.attrs.variant === "fcolorbox") style.push(`border:1px solid ${border || "currentColor"}`);
        if (fill) style.push(`background-color:${fill}`);
      }
      if (mark.attrs.variant === "scalebox") {
        const scale = value => /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value || "") && Number(value) > 0 && Number(value) <= 5 ? value : "1";
        const x = Number(scale(args[0]));
        style.push("display:inline-block", `font-size:${x * 100}%`, "vertical-align:middle");
      }
      if (mark.attrs.variant === "raisebox") {
        const length = /^(?:[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|ex|bp|dd|cc|sp))$/;
        const raise = length.test(args[0] || "") ? args[0] : "0pt";
        const size = args.find(value => /^size:(?:\d+(?:\.\d+)?|\.\d+)em$/.test(value || ""))?.slice(5);
        style.push("display:inline-block", `vertical-align:${raise}`);
        if (size) style.push(`font-size:${size}`);
      }
      if (mark.attrs.variant === "parbox") {
        const options = args;
        const rawWidth = options.at(-1);
        const width = /^(?:\d+(?:\.\d+)?|\.\d+)\\(?:textwidth|linewidth)$/.test(rawWidth || "")
          ? `${Number.parseFloat(rawWidth) * 100}%` : rawWidth;
        const position = /^[tcb]$/.test(options[0] || "") ? options[0] : "c";
        const height = options.length >= 3 ? options[1] : "";
        const vertical = ({ t: "top", c: "middle", b: "bottom" })[position] || "middle";
        style.push("display:inline-block", "box-sizing:border-box", "max-width:100%", "white-space:normal", `vertical-align:${vertical}`);
        if (width) style.push(`width:min(100%, ${width.replace("\\textwidth", "100%").replace("\\linewidth", "100%")})`);
        if (height && /^(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|ex|bp|dd|cc|sp)$/.test(height)) style.push(`min-height:${height}`);
      }
      if (style.length) attrs.style = style.join(";");
      return ["span", attrs, 0];
    },
  },
  typst_rotate: {
    attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null }, sourceOrder: { default: null }, args: { default: "" } },
    toDOM(mark) {
      const angle = /^\s*([-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:deg|rad|turn))(?:\s*,\s*reflow:\s*(?:true|false))?\s*$/.exec(mark.attrs.args)?.[1] || "";
      return ["span", { class: "pm-typst-rotate", style: angle ? `display:inline-block;transform:rotate(${angle})` : "" }, 0];
    },
  },
  typst_scope: { attrs: { sourceOpen: { default: "#[" }, sourceClose: { default: "]" } }, toDOM: () => ["span", { class: "pm-typst-scope" }, 0] },
  text_color: {
    attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, color: { default: "" } },
    toDOM(mark) { return ["span", { class: "pm-text-color", style: safeColor(mark.attrs.color) ? `color:${mark.attrs.color}` : "" }, 0]; },
  },
};

const latexStyle = new Map([
  ["texttt", "code"], ["textsc", "smallcaps"], ["textrm", "roman"], ["textnormal", "normal"], ["textsf", "sans"],
  ["textsuperscript", "superscript"], ["textsubscript", "subscript"], ["underline", "underline"],
  ["uline", "underline"], ["uuline", "underline"], ["uwave", "underline"], ["ul", "underline"],
  ["sout", "strike"], ["xout", "strike"], ["st", "strike"], ["hl", "highlight"],
  ["textsl", "slanted"], ["textup", "upright"], ["textmd", "medium"],
]);
const typstStyle = new Map([["underline", "underline"], ["strike", "strike"], ["smallcaps", "smallcaps"]]);
// Plain prose only: no markup, math, references, calls or comment starts.
const typstBoxLiteral = content => /\S/.test(content) && !/[\\#$@*_`[\]{}<>~]/.test(content) && !content.includes("//");
const escapedAt = (source, index) => {
  let slashes = 0;
  for (let i = index - 1; i >= 0 && source[i] === "\\"; i--) slashes++;
  return slashes % 2 === 1;
};

/** Returns balanced, one-line native style wrappers for inline parsing. */
export function scanStyleInline(source, format, context = {}) {
  const found = [];
  if (format === "latex") {
    found.push(...scanLatexAuthorNotes(source, context.latexAuthorNoteOverrides));
    // Each argument owns its original delimiters, so edits retain native spelling.
    for (const match of source.matchAll(/\\(added|deleted|lettrine|epigraph|IEEEPARstart|uppercase|lowercase|beamerbutton|so|MakeUppercase)(?![A-Za-z@])[ \t]*/g)) {
      if (escapedAt(source, match.index)) continue;
      let cursor = match.index + match[0].length;
      if (source[cursor] === "[") {
        const end = balancedGroupEnd(source, cursor, "[", "]");
        if (end == null) continue;
        cursor = end;
        while (/[ \t]/.test(source[cursor] || "")) cursor++;
      }
      const args = [], count = ["lettrine", "epigraph", "IEEEPARstart"].includes(match[1]) ? 2 : 1;
      for (let n = 0; n < count; n++) {
        if (source[cursor] !== "{") break;
        const end = balancedGroupEnd(source, cursor, "{", "}");
        if (end == null) break;
        args.push({ open: cursor, end });
        cursor = end;
        while (/[ \t]/.test(source[cursor] || "")) cursor++;
      }
      if (args.length !== count || /[\r\n]/.test(source.slice(match.index, args.at(-1).end))) continue;
      for (let n = 0; n < args.length; n++) {
        const arg = args[n], from = n ? args[n - 1].end : match.index;
        found.push({ from, to: arg.end, contentFrom: arg.open + 1, contentTo: arg.end - 1,
          textWrapper: true,
          ...(["epigraph", "lettrine"].includes(match[1]) ? { emptyPolicy: "keep" } : {}),
          type: match[1] === "deleted" ? "strike" : match[1] === "added" ? "underline" : "normal",
          open: source.slice(from, arg.open + 1), close: "}",
          ...(["epigraph", "lettrine", "IEEEPARstart"].includes(match[1]) ? { variant: `${match[1]}-${n ? "author" : "text"}` } : {}) });
      }
    }
    const boxes = /\\(fbox|framebox|colorbox|fcolorbox|scalebox|raisebox|parbox)(?![A-Za-z@])[ \t]*/g;
    for (const match of source.matchAll(boxes)) {
      if (escapedAt(source, match.index)) continue;
      const name = match[1], args = [];
      let cursor = match.index + match[0].length;
      const readOptional = () => {
        if (source[cursor] !== "[") return false;
        const end = balancedGroupEnd(source, cursor, "[", "]");
        if (end == null || /[\r\n]/.test(source.slice(cursor, end))) return false;
        args.push(source.slice(cursor + 1, end - 1));
        cursor = end;
        while (/[ \t]/.test(source[cursor] || "")) cursor++;
        return true;
      };
      const readRequired = (content = false) => {
        if (source[cursor] !== "{") return false;
        const end = balancedGroupEnd(source, cursor, "{", "}");
        if (end == null || /[\r\n]/.test(source.slice(cursor, end))) return false;
        args.push(source.slice(cursor + 1, end - 1));
        cursor = end;
        if (!content) while (/[ \t]/.test(source[cursor] || "")) cursor++;
        return true;
      };
      if (name === "framebox") {
        readOptional();
        if (args.length) readOptional();
      } else if (name === "scalebox") {
        if (!readRequired()) continue;
        readOptional();
      } else if (name === "colorbox") {
        if (!readRequired()) continue;
      } else if (name === "fcolorbox") {
        if (!readRequired() || !readRequired()) continue;
      } else if (name === "raisebox") {
        if (!readRequired()) continue;
        readOptional();
        readOptional();
        if (!/^(?:[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|ex|bp|dd|cc|sp))$/.test(args[0] || "") ||
            !args.slice(1).every(value => /^(?:[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|ex|bp|dd|cc|sp))$/.test(value))) continue;
      } else if (name === "parbox") {
        readOptional();
        if (source[cursor] === "[") readOptional();
        if (source[cursor] === "[") readOptional();
        if (!readRequired()) continue;
        if (!/^(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|ex|bp|dd|cc|sp|\\textwidth|\\linewidth)$/.test(args.at(-1) || "") ||
            args.slice(0, -1).some((value, index) => index === 0 ? !/^[tcb]$/.test(value) : !/^(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|ex|bp|dd|cc|sp)|[stcb]$/.test(value))) continue;
      }
      const options = args.slice();
      if (name === "scalebox" && (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(options[0] || "") || Number(options[0]) <= 0 || Number(options[0]) > 5 ||
          options.length > 1 && (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(options[1]) || Number(options[1]) <= 0 || Number(options[1]) > 5))) continue;
      if (name === "framebox" && (options.length > 2 || options[0] && !/^(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|rem|px)$/.test(options[0]) || options[1] && !/^[lcrs]$/.test(options[1]))) continue;
      if ((name === "colorbox" || name === "fcolorbox") && !options.every(latexBoxColor)) continue;
      const contentFrom = cursor + 1;
      if (!readRequired(true)) continue;
      const contentEnd = cursor - 1;
      let visibleFrom = contentFrom;
      let content = source.slice(contentFrom, contentEnd);
      const styleArgs = args.slice(0, -1);
      if (name === "raisebox") {
        const tiny = /^\\(tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)\b[ \t]+/.exec(content);
        if (tiny) {
          const sizes = new Map([["tiny", ".5em"], ["scriptsize", ".7em"], ["footnotesize", ".8em"], ["small", ".9em"], ["normalsize", "1em"], ["large", "1.2em"], ["Large", "1.44em"], ["LARGE", "1.73em"], ["huge", "2.07em"], ["Huge", "2.49em"]]);
          styleArgs.push(`size:${sizes.get(tiny[1])}`);
          visibleFrom += tiny[0].length;
          content = source.slice(visibleFrom, contentEnd);
        }
      }
      const strut = /^\\strut(?![A-Za-z@])[ \t]*/.exec(content);
      if (strut) { visibleFrom += strut[0].length; content = source.slice(visibleFrom, contentEnd); }
      if (!content.trim() || /[{}]/.test(content)) continue;
      let safeBody = true;
      for (let i = 0; i < content.length; i++) {
        if (content[i] !== "\\") continue;
        const next = content[++i];
        if (!"%$&_#{}".includes(next || "")) { safeBody = false; break; }
      }
      if (!safeBody) continue;
      found.push({ from: match.index, to: cursor, contentFrom: visibleFrom, contentTo: contentEnd,
        type: "latex_box", variant: name, args: JSON.stringify(styleArgs),
        open: source.slice(match.index, visibleFrom), close: "}" });
    }
    for (const match of source.matchAll(/\\(alert|marginpar|footnotetext)(?![A-Za-z@])[ \t]*/g)) {
      if (escapedAt(source, match.index)) continue;
      const name = match[1];
      let cursor = match.index + match[0].length;
      if (name === "alert" && source[cursor] === "<") {
        const close = source.indexOf(">", cursor + 1);
        if (close < 0) continue;
        cursor = close + 1;
      } else if (name !== "alert" && source[cursor] === "[") {
        const close = balancedGroupEnd(source, cursor, "[", "]");
        if (close == null || name === "footnotetext" && !/^\d+$/.test(source.slice(cursor + 1, close - 1).trim())) continue;
        cursor = close;
      }
      while (/[ \t]/.test(source[cursor] || "")) cursor++;
      if (source[cursor] !== "{") continue;
      const end = balancedGroupEnd(source, cursor, "{", "}");
      if (end == null || /[\r\n]/.test(source.slice(match.index, end)) || !source.slice(cursor + 1, end - 1).trim()) continue;
      found.push({ from: match.index, to: end, contentFrom: cursor + 1, contentTo: end - 1,
        open: source.slice(match.index, cursor + 1), close: "}",
        ...(name === "alert" ? { type: "text_color", color: "red" }
          : { type: "text_style", args: name === "marginpar" ? "style:italic" : "size:0.8em" }) });
    }
    const onslide = /\\onslide(?![A-Za-z@])[ \t]*/g;
    for (const match of source.matchAll(onslide)) {
      if (escapedAt(source, match.index)) continue;
      let cursor = match.index + match[0].length;
      if (source[cursor] !== "<") continue;
      const overlayEnd = source.indexOf(">", cursor + 1);
      if (overlayEnd < 0 || !/^[0-9,*+.-]+$/.test(source.slice(cursor + 1, overlayEnd))) continue;
      cursor = overlayEnd + 1;
      while (/[ \t]/.test(source[cursor] || "")) cursor++;
      if (source[cursor] !== "{") continue;
      const end = balancedGroupEnd(source, cursor, "{", "}");
      if (end == null || /[\r\n\\{}%$]/.test(source.slice(cursor + 1, end - 1))) continue;
      const content = source.slice(cursor + 1, end - 1);
      if (!content.trim()) continue;
      found.push({ from: match.index, to: end, contentFrom: cursor + 1, contentTo: end - 1,
        type: "beamer_overlay", open: source.slice(match.index, cursor + 1), close: "}" });
    }
    const enquote = /\\(?:enquote\*?|textquote)\s*\{/g;
    for (const match of source.matchAll(enquote)) {
      const openAt = match.index + match[0].lastIndexOf("{");
      const end = balancedGroupEnd(source, openAt, "{", "}");
      if (end == null || /[\r\n]/.test(source.slice(match.index, end))) continue;
      found.push({ from: match.index, to: end, contentFrom: openAt + 1, contentTo: end - 1, type: "enquote", open: source.slice(match.index, openAt + 1), close: "}" });
    }
    const textls = /\\textls(?:\[(\d{1,4})\])?\s*\{/g;
    for (const match of source.matchAll(textls)) {
      const openAt = match.index + match[0].lastIndexOf("{");
      const end = balancedGroupEnd(source, openAt, "{", "}");
      if (end == null || /[\r\n]/.test(source.slice(match.index, end))) continue;
      const amount = match[1] == null ? 0 : Number(match[1]);
      if (Math.abs(amount) > 1000) continue;
      found.push({ from: match.index, to: end, contentFrom: openAt + 1, contentTo: end - 1,
        type: "text_style", open: source.slice(match.index, openAt + 1), close: "}", args: "tracking:" + amount / 1000 + "em" });
    }
    const declaration = /\{\s*\\(bfseries|itshape|scshape|ttfamily|rmfamily|sffamily|normalfont|em|bf|it|sc|tt|rm|sf)\b\s+/g;
    const declarationStyle = new Map([
      ["bfseries", "strong"], ["bf", "strong"], ["itshape", "em"], ["it", "em"], ["em", "em"],
      ["scshape", "smallcaps"], ["sc", "smallcaps"], ["ttfamily", "code"], ["tt", "code"],
      ["rmfamily", "roman"], ["rm", "roman"], ["sffamily", "sans"], ["sf", "sans"], ["normalfont", "normal"],
    ]);
    for (const match of source.matchAll(declaration)) {
      const openAt = match.index;
      const end = balancedGroupEnd(source, openAt, "{", "}");
      if (end == null || /[\r\n]/.test(source.slice(openAt, end))) continue;
      found.push({ from: openAt, to: end, contentFrom: match.index + match[0].length, contentTo: end - 1, type: declarationStyle.get(match[1]), open: source.slice(openAt, match.index + match[0].length), close: "}" });
    }
    const fontSizes = new Map([
      ["tiny", ".5em"], ["scriptsize", ".7em"], ["footnotesize", ".8em"], ["small", ".9em"],
      ["normalsize", "1em"], ["large", "1.2em"], ["Large", "1.44em"], ["LARGE", "1.73em"],
      ["huge", "2.07em"], ["Huge", "2.49em"],
    ]);
    const sizeDeclaration = /\{\s*\\(tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)\b\s+/g;
    for (const match of source.matchAll(sizeDeclaration)) {
      const end = balancedGroupEnd(source, match.index, "{", "}");
      if (end == null || /[\r\n]/.test(source.slice(match.index, end))) continue;
      const size = fontSizes.get(match[1]);
      found.push({ from: match.index, to: end, contentFrom: match.index + match[0].length, contentTo: end - 1,
        type: "text_style", open: source.slice(match.index, match.index + match[0].length), close: "}", args: `size:${size}` });
    }
    const foreign = /\\foreignlanguage\s*\{/g;
    for (const match of source.matchAll(foreign)) {
      const languageEnd = balancedGroupEnd(source, match.index + match[0].lastIndexOf("{"), "{", "}");
      if (languageEnd == null || source[languageEnd] !== "{") continue;
      const end = balancedGroupEnd(source, languageEnd, "{", "}");
      if (end == null || /[\r\n]/.test(source.slice(match.index, end))) continue;
      const language = source.slice(match.index + match[0].length, languageEnd - 1).trim();
      if (!safeLanguage(language)) continue;
      found.push({ from: match.index, to: end, contentFrom: languageEnd + 1, contentTo: end - 1, type: "text_style",
        open: source.slice(match.index, languageEnd + 1), close: "}", args: `lang:${language}` });
    }
    const polyglossia = /\\text([A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*)\s*\{/g;
    for (const match of source.matchAll(polyglossia)) {
      if (escapedAt(source, match.index) || !context.latexOtherLanguages?.has(match[1])) continue;
      const openAt = match.index + match[0].lastIndexOf("{");
      const end = balancedGroupEnd(source, openAt, "{", "}");
      if (end == null || /[\r\n]/.test(source.slice(match.index, end))) continue;
      found.push({ from: match.index, to: end, contentFrom: openAt + 1, contentTo: end - 1,
        type: "text_style", open: source.slice(match.index, openAt + 1), close: "}", args: `lang:${match[1]}` });
    }
    const newthought = /\\newthought\s*\{/g;
    for (const match of source.matchAll(newthought)) {
      if (escapedAt(source, match.index)) continue;
      const openAt = match.index + match[0].lastIndexOf("{");
      const end = balancedGroupEnd(source, openAt, "{", "}");
      if (end == null || /[\r\n]/.test(source.slice(match.index, end)) || !source.slice(openAt + 1, end - 1).trim()) continue;
      found.push({ from: match.index, to: end, contentFrom: openAt + 1, contentTo: end - 1,
        type: "smallcaps", open: source.slice(match.index, openAt + 1), close: "}" });
    }
    const scopedColor = /\{\s*\\color\s*\{/g;
    for (const match of source.matchAll(scopedColor)) {
      const colorOpen = match.index + match[0].lastIndexOf("{");
      const colorEnd = balancedGroupEnd(source, colorOpen, "{", "}");
      if (colorEnd == null) continue;
      const end = balancedGroupEnd(source, match.index, "{", "}");
      if (end == null || /[\r\n]/.test(source.slice(match.index, end))) continue;
      const color = source.slice(colorOpen + 1, colorEnd - 1).trim();
      if (!safeColor(color)) continue;
      const contentStart = colorEnd;
      const whitespace = /^\s*/.exec(source.slice(contentStart, end - 1))?.[0] || "";
      found.push({ from: match.index, to: end, contentFrom: contentStart + whitespace.length, contentTo: end - 1, type: "text_color", open: source.slice(match.index, contentStart + whitespace.length), close: "}", color });
    }
    const colored = /\\textcolor\s*\{/g;
    for (const match of source.matchAll(colored)) {
      const colorOpen = match.index + match[0].lastIndexOf("{");
      const colorEnd = balancedGroupEnd(source, colorOpen, "{", "}");
      if (colorEnd == null || source[colorEnd] !== "{") continue;
      const end = balancedGroupEnd(source, colorEnd, "{", "}");
      if (end == null || /[\r\n]/.test(source.slice(match.index, end))) continue;
      const color = source.slice(colorOpen + 1, colorEnd - 1).trim();
      const open = source.slice(match.index, colorEnd + 1);
      found.push({ from: match.index, to: end, contentFrom: colorEnd + 1, contentTo: end - 1, type: "text_color", open, close: "}", color });
    }
    const re = /\\(texttt|textsc|textrm|textnormal|textsf|textsl|textup|textmd|textsuperscript|textsubscript|underline|uline|uuline|uwave|ul|sout|xout|st|hl)\s*\{/g;
    for (const match of source.matchAll(re)) {
      const open = match.index + match[0].lastIndexOf("{");
      const end = balancedGroupEnd(source, open, "{", "}");
      if (end == null || /[\r\n]/.test(source.slice(match.index, end))) continue;
      const variant = ({ uuline: "double", uwave: "wavy", xout: "cross" })[match[1]];
      found.push({ from: match.index, to: end, contentFrom: open + 1, contentTo: end - 1, type: latexStyle.get(match[1]),
        open: source.slice(match.index, open + 1), close: "}", ...(variant ? { variant } : {}) });
    }
    return found;
  }
  for (const [name, baseArgs] of context.typstTextStyles || []) {
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const calls = new RegExp(`#${escapedName}(?![\\w-])`, "g");
    for (const match of source.matchAll(calls)) {
      if (escapedAt(source, match.index)) continue;
      let cursor = match.index + match[0].length, callArgs = "";
      if (source[cursor] === "(") {
        const argsEnd = balancedGroupEnd(source, cursor, "(", ")");
        if (argsEnd == null) continue;
        callArgs = source.slice(cursor + 1, argsEnd - 1).trim();
        cursor = argsEnd;
      }
      while (/[ \t]/.test(source[cursor] || "")) cursor++;
      if (source[cursor] !== "[") continue;
      const end = balancedGroupEnd(source, cursor, "[", "]");
      if (end == null || /[\r\n]/.test(source.slice(match.index, end))) continue;
      const body = source.slice(cursor + 1, end - 1);
      if (!body.trim() || /[#@$`]|\/\/|\/\*/.test(body)) continue;
      const args = [baseArgs, callArgs].filter(Boolean).join(", ");
      found.push({ from: match.index, to: end, contentFrom: cursor + 1, contentTo: end - 1,
        type: "text_style", open: source.slice(match.index, cursor + 1), close: "]", args });
    }
  }
  found.push(...scanTypstLiteralLayout(source));
  const re = /#(underline|strike|smallcaps|highlight|super|sub|text|box)\b/g;
  for (const match of source.matchAll(re)) {
    if (match[1] === "box" && escapedAt(source, match.index)) continue;
    let cursor = match.index + match[0].length;
    while (/[ \t]/.test(source[cursor] || "\0")) cursor++;
    let args = "";
    if (source[cursor] === "(") {
      const end = balancedGroupEnd(source, cursor, "(", ")");
      if (end == null) continue;
      args = source.slice(cursor + 1, end - 1);
      cursor = end;
      while (/[ \t]/.test(source[cursor] || "\0")) cursor++;
    }
    if (source[cursor] !== "[") continue;
    const end = markupGroupEnd(source, cursor);
    if (end == null || /[\r\n]/.test(source.slice(match[1] === "text" ? cursor : match.index, end))) continue;
    if (match[1] === "box") {
      const content = source.slice(cursor + 1, end - 1);
      if (!content.trim() || source[end] === "[") continue;
      found.push({ from: match.index, to: end, contentFrom: cursor + 1, contentTo: end - 1, type: "box", open: source.slice(match.index, cursor + 1), close: "]", args, literalBox: typstBoxLiteral(content) });
      continue;
    }
    let type = typstStyle.get(match[1]) || ({ highlight: "highlight", super: "superscript", sub: "subscript" })[match[1]];
    if (match[1] === "text") type = "text_style";
    if (!type) continue;
    const open = source.slice(match.index, cursor + 1);
    found.push({ from: match.index, to: end, contentFrom: cursor + 1, contentTo: end - 1, type, open, close: "]", args });
  }
  if (format === "typst") {
    for (const match of source.matchAll(/#(strong|overline|upper|lower)\b/g)) {
      if (escapedAt(source, match.index)) continue;
      let cursor = match.index + match[0].length, delta = null;
      while (/[ \t]/.test(source[cursor] || "")) cursor++;
      if (match[1] === "strong" && source[cursor] !== "(") continue;
      if (match[1] === "strong" && source[cursor] === "(") {
        const argsEnd = balancedGroupEnd(source, cursor, "(", ")");
        if (argsEnd == null || /[\r\n]/.test(source.slice(match.index, argsEnd))) continue;
        const args = /^\s*delta\s*:\s*(-?\d+)\s*$/.exec(source.slice(cursor + 1, argsEnd - 1));
        if (!args) continue;
        delta = Number(args[1]);
        if (!Number.isSafeInteger(delta) || delta < -999 || delta > 600) continue;
        cursor = argsEnd;
        while (/[ \t]/.test(source[cursor] || "")) cursor++;
      } else if (match[1] !== "strong" && source[cursor] === "(") continue;
      if (source[cursor] !== "[") continue;
      const end = balancedGroupEnd(source, cursor, "[", "]");
      if (end == null || /[\r\n]/.test(source.slice(match.index, end))) continue;
      const body = source.slice(cursor + 1, end - 1);
      if (!body.trim() || /\/\/|\/\*/.test(body)) continue;
      const type = match[1] === "strong" ? "typst_strong_delta" : match[1] === "overline" ? "overline" : `typst_${match[1]}`;
      found.push({ from: match.index, to: end, contentFrom: cursor + 1, contentTo: end - 1,
        type, open: source.slice(match.index, cursor + 1), close: "]", ...(delta == null ? {} : { delta }) });
    }
  }
  for (let at = 0; at < source.length - 1; at++) {
    if (!source.startsWith("#[", at) || escapedAt(source, at)) continue;
    const end = balancedGroupEnd(source, at + 1, "[", "]");
    if (end == null || /[\r\n]/.test(source.slice(at, end))) continue;
    const body = source.slice(at + 2, end - 1);
    if (!body.trim() || /#(?:let|show|import|include)\b/.test(body) || /\$[^$]*\$/.test(body)) continue;
    found.push({ from: at, to: end, contentFrom: at + 2, contentTo: end - 1, type: "typst_scope", open: "#[", close: "]" });
  }
  return found;
}

/** Literal Typst box spans on a line; shared by the inline parser and the block classifier. */
export function typstLiteralBoxSpans(source) {
  return scanStyleInline(source, "typst").filter(span => span.type === "box" && "literalBox" in span && span.literalBox);
}
