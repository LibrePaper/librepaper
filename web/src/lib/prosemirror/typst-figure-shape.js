import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";
import { splitTypstArgs } from "./tables.js";

const literalLength = (value, allowPercent) => {
  const match = /^(\d+(?:\.\d+)?|\.\d+)(pt|mm|cm|in|em|%)$/.exec(value);
  if (!match || match[2] === "%" && !allowPercent) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0 || amount > (match[2] === "%" ? 100 : 500)) return null;
  return { amount, unit: match[2], css: `${match[1]}${match[2]}` };
};

/** Parse only literal circle and rectangle bodies from a bounded Typst figure. */
export function typstFigureShape(source) {
  if (typeof source !== "string") return null;
  const head = /^\s*#figure\s*\(/.exec(source);
  if (!head) return null;
  const open = head[0].lastIndexOf("(");
  const close = balancedGroupEnd(source, open, "(", ")");
  if (close == null || !/^\s*(?:<[^<>\s]+>)?\s*$/.test(source.slice(close))) return null;
  const args = splitTypstArgs(source, open + 1, close - 1);
  if (!args?.length) return null;
  const body = source.slice(args[0].from, args[0].to).trim();
  let match = /^circle\(\s*radius\s*:\s*(\d+(?:\.\d+)?|\.\d+)(pt|mm|cm|in|em)\s*\)$/.exec(body);
  if (match) {
    const radius = literalLength(`${match[1]}${match[2]}`, false);
    return radius ? { kind: "circle", radius } : null;
  }
  match = /^rect\(\s*width\s*:\s*(\d+(?:\.\d+)?|\.\d+)(pt|mm|cm|in|em|%)(?:\s*,\s*height\s*:\s*(\d+(?:\.\d+)?|\.\d+)(pt|mm|cm|in|em|%))?\s*\)$/.exec(body);
  if (!match) return null;
  const width = literalLength(`${match[1]}${match[2]}`, true);
  const height = match[3] ? literalLength(`${match[3]}${match[4]}`, true) : null;
  return width && (!match[3] || height) ? { kind: "rect", width, height } : null;
}
