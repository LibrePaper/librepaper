import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";
import { latexEnvironment } from "../prosemirror-shared/advanced.js";
import { fingerprint } from "../prosemirror-shared/native.js";

function paragraph(raw, content) {
  const node = {
    type: "paragraph",
    attrs: { raw, format: "latex", leading: "", trailing: "", original: "" },
    content,
  };
  node.attrs.original = fingerprint(node);
  return node;
}

/** Keep reference-bearing optional theorem titles editable as inline source. */
export function parseLatexInlineTitleContainer(source, parseInline, declarations) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const range = latexEnvironment(source, leading);
  if (!range || (!["theorem", "proof"].includes(range.environment) && !declarations?.get(range.environment)?.optionalTitle) || source.slice(range.end).trim()) return null;
  let titleOpen = range.openEnd;
  while (/[ \t\r\n]/.test(source[titleOpen] || "")) titleOpen++;
  if (source[titleOpen] !== "[") return null;
  const titleEnd = balancedGroupEnd(source, titleOpen, "[", "]");
  if (titleEnd == null || titleEnd > range.closeStart) return null;
  const titleFrom = titleOpen + 1, titleTo = titleEnd - 1;
  const titleRaw = source.slice(titleFrom, titleTo);
  if (!titleRaw || /(?<!\\)%/.test(titleRaw)) return null;
  const bodyRange = [titleEnd, range.closeStart];
  while (bodyRange[0] < bodyRange[1] && /\s/.test(source[bodyRange[0]])) bodyRange[0]++;
  bodyRange[1] -= /(?:\r?\n[ \t]*)+$/.exec(source.slice(...bodyRange))?.[0].length || 0;
  const bodyRaw = source.slice(bodyRange[0], bodyRange[1]);
  if (!bodyRaw || /\\(?:begin|includegraphics|input|include|verb|lstinline)\b/.test(bodyRaw) || /\r?\n[ \t]*\r?\n/.test(bodyRaw)) return null;
  const children = [
    paragraph(titleRaw, parseInline(titleRaw) || []),
    paragraph(bodyRaw, parseInline(bodyRaw) || []),
  ];
  return {
    type: "container",
    attrs: {
      environment: range.environment,
      title: "",
      titleMode: "latex-title-paragraph",
      raw: source,
      format: "latex",
      sourceRanges: [[titleFrom, titleTo], bodyRange],
    },
    content: children,
  };
}
