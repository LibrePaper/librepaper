import { parseDocument } from "../prosemirror-v2/parse.js";

const excluded = /\bltx_(?:ref|cite|tag|ref_tag|bibitem|note|note_mark|author_notes|role_mark|mark|math|equation|equationgroup)\b/;
const semantic = /\bltx_(?:caption|personname|keywords|title_document|acknowledgements)\b/;
const formatting = /\bltx_(?:font_(?:bold|italic|sansserif|serif|typewriter|smallcaps)|inline-quote|underline)\b/;

// The compiler supplies the origin and exact source interval. A style alone
// cannot authorize an edit, and a call shared by generated labels is fine
// provided the argument's own source interval is unique.
function safeArgument(node, output, text, source, input, invocation, fields) {
  if (!/[\p{L}\p{N}]/u.test(text) || /[\\{}%#&_$~^\r\n]/.test(text)) return false;
  let authored = false;
  let prose = false, styled = false, structure = false, contextual = false;
  for (let el = node.parentElement; el; el = el.parentElement) {
    const classes = el.getAttribute?.("class") ?? "";
    // LaTeXML points nested formatting at the outer command. Check both
    // the compiler interval and the native argument containing that text.
    if (el.matches("a.ltx_href,sub.ltx_sub,sup.ltx_sup")) {
      if (!invocation || invocation.file !== source.file || !output.hasInvocation) return false;
      const field = fields().get(source.from);
      const extents = field?.extents;
      if (field?.to !== source.to || !extents?.some(e => e.from === invocation.from)) return false;
      const tag = el.localName;
      const exact = extents.some(e => e.bodyFrom <= source.from && e.bodyTo >= source.to &&
        (tag === "a" ? input.startsWith("\\href{", e.from) : e.mark === (tag === "sub" ? "subscript" : "superscript")));
      if (!exact) return false;
      authored = styled = true;
    } else if (el.matches("a,cite,sup,sub") || el.getAttribute?.("role") === "link" || excluded.test(classes)) return false;
    if (/\bltx_personname\b/.test(classes) && !/\p{L}/u.test(text)) return false;
    prose ||= el.matches("p") || /\bltx_p\b/.test(classes);
    structure ||= el.matches("h1,h2,h3,h4,h5,h6,td,th");
    contextual ||= el.matches("caption,figcaption") || semantic.test(classes);
    styled ||= el.matches("strong,em,b,i") || formatting.test(classes) ||
      (/\bltx_text\b/.test(classes) && /^#[0-9a-f]{6}$/i.test(el.style?.getPropertyValue?.("--ltx-fg-color")?.trim()));
  }
  if (!prose && !structure && !contextual) return false;
  const { from, to, file } = source;
  if (!(styled || contextual || structure) || text !== input.slice(from, to)) return false;

  // Inline formatting, nonbreaking spaces and math can split one argument.
  // The delimiters stay outside the edit. Without an opening brace, avoid
  // any span that could be a single unbraced token.
  const left = input[from - 1], right = input[to];
  if (!["{", "}", "~", "$"].includes(left) || input[from - 2] === "\\" ||
      !["}", "\\", "~", "$"].includes(right)) return false;
  if (left !== "{" && (right !== "}" || [...text.trim()].length < 2)) return false;
  if (authored || !output.hasInvocation) return true;
  return (styled || contextual) && invocation != null && invocation.file === file &&
    left === "{" && invocation.to === from - 1 && input[invocation.from] === "\\";
}

// The shared validator has already checked exact literal spelling, ownership
// and overlap. Only the argument path needs additional DOM evidence.
export function editability(project, { latexArguments = true } = {}) {
  if (!/\.tex$/i.test(project.main)) return (_, output) => output.origin === "literal";
  let parsed, byOffset;
  return (node, output, span, source, invocation) => {
    if (output.origin === "literal") return !output.hasInvocation;
    if (!latexArguments) return false;
    const input = project.texts[source.file];
    const document = () => parsed ??= parseDocument(input, "latex");
    if (output.origin === "definition") {
      // LaTeXML stores the authored title in a macro. Only accept text
      // immediately inside the original, top-level title argument.
      if (source.file !== project.main || invocation?.file !== source.file ||
          input.slice(invocation.from, invocation.to) !== "\\title" ||
          invocation.to + 1 !== source.from ||
          !node.parentElement?.matches("h1.ltx_title_document") ||
          !document().blocks.some(block => block.extents?.some(extent =>
            extent.from === invocation.from && extent.bodyFrom === source.from && extent.bodyTo >= source.to))) return false;
    } else if (output.origin !== "argument") return false;
    return safeArgument(node, output, node.data.slice(span.from, span.to), source, input, invocation,
      () => byOffset ??= new Map(document().fields.map(f => [f.from, f])));
  };
}
