import { scanInlineCode } from "../prosemirror-shared/inline-scanner.js";

export function visibleClipboardText(slice, format) {
  const content = slice?.content;
  if (!content?.textBetween) return "";
  const leafText = node => {
    const attrs = node.attrs || {};
    switch (node.type?.name) {
      case "literal":
        return String(attrs.value ?? "");
      case "math_inline":
      case "math_display":
        return String(attrs.value ?? attrs.originalValue ?? "");
      case "citation":
        return `[@${String(attrs.value ?? "")}]`;
      case "raw_inline": {
        const value = String(attrs.value ?? "");
        if (["markdown", "quarto"].includes(attrs.format)) {
          const code = /^(`+)(?!`)([\s\S]+?)\1$/.exec(value);
          if (!code) return value;
          const literal = code[2].replace(/\r?\n/g, " ");
          return literal.trim() && literal.startsWith(" ") && literal.endsWith(" ") ? literal.slice(1, -1) : literal;
        }
        const inlineCode = scanInlineCode(value, attrs.format || format)
          .find(item => item.from === 0 && item.to === value.length);
        return inlineCode?.visible ?? value;
      }
      case "quarto_cell":
        return String(attrs.body ?? attrs.raw ?? "");
      case "raw_block":
        return String(attrs.value ?? "");
      default:
        return String(attrs.value ?? attrs.raw ?? node.textContent ?? "");
    }
  };
  return content.textBetween(0, content.size, "\n", leafText);
}
