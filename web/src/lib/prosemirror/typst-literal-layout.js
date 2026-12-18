import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";
import { markupGroupEnd } from "./typst-content-calls.js";

const number = String.raw`[-+]?(?:\d+(?:\.\d+)?|\.\d+)`;
const percent = `${number}%`;
const angle = `${number}(?:deg|rad|turn)`;
const color = String.raw`[a-z]+(?:\.(?:lighten|darken)\(\s*(?:\d+(?:\.\d+)?|\.\d+)%\s*\))?`;
const metricBox = new RegExp(`^\\s*fill\\s*:\\s*${color}\\s*,\\s*text\\(\\s*bottom-edge\\s*:\\s*(?:"(?:descender|baseline)"|${number}(?:pt|em|mm|cm))\\s*\\)\\[`);
const scale = new RegExp(`^\\s*x\\s*:\\s*${percent}(?:\\s*,\\s*reflow\\s*:\\s*(?:true|false))?\\s*$`);
const skew = new RegExp(`^\\s*ax\\s*:\\s*${angle}\\s*$`);

/** Literal layout arguments only. No expressions or arbitrary function execution. */
export function scanTypstLiteralLayout(source) {
  const found = [];
  for (const match of source.matchAll(/#(box|scale|skew)\s*\(/g)) {
    let slashes = 0;
    for (let at = match.index - 1; at >= 0 && source[at] === "\\"; at--) slashes++;
    if (slashes % 2) continue;
    const argsFrom = match.index + match[0].length;
    let open, end, close;
    if (match[1] === "box") {
      const prefix = metricBox.exec(source.slice(argsFrom));
      if (!prefix) continue;
      open = argsFrom + prefix[0].length - 1;
      end = markupGroupEnd(source, open);
      if (end == null || source[end] !== ")") continue;
      close = "])";
    } else {
      const argsEnd = balancedGroupEnd(source, argsFrom - 1, "(", ")");
      if (argsEnd == null || !(match[1] === "scale" ? scale : skew).test(source.slice(argsFrom, argsEnd - 1))) continue;
      open = argsEnd;
      while (/[ \t]/.test(source[open] || "")) open++;
      if (source[open] !== "[") continue;
      end = markupGroupEnd(source, open);
      close = "]";
    }
    if (end == null || /[#@$`]|\/\/|\/\*/.test(source.slice(open + 1, end - 1))) continue;
    found.push({ from: match.index, to: end + (close === "])" ? 1 : 0), contentFrom: open + 1,
      contentTo: end - 1, type: "text_style", open: source.slice(match.index, open + 1), close });
  }
  return found;
}
