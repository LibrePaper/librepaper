import { latexEnvironment } from "./advanced.js";
import { balancedGroupEnd } from "./inline-scanner.js";
import { parseSubfloatFigure } from "./latex-subfloat.js";

function group(source, at) {
  while (/[ \t\r\n]/.test(source[at] || "")) at++;
  if (source[at] !== "{") return null;
  const end = balancedGroupEnd(source, at, "{", "}");
  return end == null ? null : { from: at, to: end, value: source.slice(at + 1, end - 1) };
}

function optional(source, at) {
  while (/[ \t]/.test(source[at] || "")) at++;
  if (source[at] !== "[") return { to: at };
  let depth = 0, escaped = false;
  for (let index = at; index < source.length; index++) {
    const char = source[index];
    if (escaped) { escaped = false; continue; }
    if (char === "\\") { escaped = true; continue; }
    if (char === "[") depth++;
    else if (char === "]" && --depth === 0) return { from: at, to: index + 1 };
  }
  return null;
}

function cssWidth(value) {
  const width = String(value || "").trim();
  const relative = /^(\d+(?:\.\d+)?|\.\d+)\\(?:linewidth|textwidth|columnwidth)$/.exec(width);
  if (relative) return `${Number(relative[1]) * 100}%`;
  if (/^\\(?:linewidth|textwidth|columnwidth)$/.test(width)) return "100%";
  return /^(?:\d+(?:\.\d+)?|\.\d+)(?:pt|mm|cm|in|em|ex)$/.test(width) ? width : "";
}

function relativeDimension(value) {
  const match = /^(\d+(?:\.\d+)?|\.\d+)?\\(linewidth|textwidth|columnwidth)$/.exec(String(value || "").trim());
  return match ? { amount: match[1] == null ? 1 : Number(match[1]), unit: match[2] } : null;
}

function caption(source, command, from = 0, to = source.length) {
  const match = new RegExp(`\\\\${command}(?![A-Za-z@])`, "g");
  match.lastIndex = from;
  const found = match.exec(source);
  if (!found || found.index >= to) return null;
  let at = found.index + found[0].length;
  if (command === "caption") {
    const short = optional(source, at);
    if (!short) return null;
    at = short.to;
  }
  if (command === "captionof") {
    const type = group(source, at);
    if (!type || type.value.trim() !== "figure") return null;
    at = type.to;
  }
  const content = group(source, at);
  if (!content) return null;
  let contentTo = content.to - 1;
  const label = /\\label\s*\{[^{}]*\}\s*$/.exec(source.slice(content.from + 1, contentTo));
  if (label) contentTo -= label[0].length;
  return { from: content.from + 1, to: contentTo, commandFrom: found.index, commandTo: content.to };
}

function graphicSpan(source, from, to) {
  const match = /\\includegraphics(?![A-Za-z@])/.exec(source.slice(from, to));
  if (!match) return null;
  const commandFrom = from + match.index;
  let at = commandFrom + match[0].length;
  const options = optional(source, at);
  if (!options) return null;
  const optionText = Number.isInteger(options.from) ? source.slice(options.from + 1, options.to - 1) : "";
  at = options.to;
  const file = group(source, at);
  if (!file || !file.value.trim()) return null;
  const width = /(?:^|,)\s*width\s*=\s*([^,\s]+)/.exec(optionText)?.[1];
  return { from: commandFrom, to: file.to, src: file.value.trim(), width: cssWidth(width), widthSource: width };
}

function paragraph(source, range, parseInline) {
  const text = source.slice(range.from, range.to);
  return {
    type: "paragraph",
    attrs: { raw: text, format: "latex", leading: "", trailing: "" },
    content: text ? parseInline(text) : [],
  };
}

function makeFigure(source, layout, ranges, images, parseInline, environment, columnWidths = [], imageWidths = [], extraAttrs = {}) {
  const ordered = ranges.slice().sort((a, b) => a.from - b.from);
  return {
    type: "figure",
    attrs: {
      src: images[0] || "",
      images,
      columnWidths,
      imageWidths,
      raw: source,
      format: "latex",
      environment,
      figureLayout: layout,
      captionRanges: ordered.map(({ from, to }) => [from, to]),
      ...extraAttrs,
    },
    content: ordered.map(range => paragraph(source, range, parseInline)),
  };
}

function singleCaptionGraphic(source, range, bodyStart, command) {
  const graphic = graphicSpan(source, bodyStart, range.closeStart);
  const captionRange = caption(source, command, bodyStart, range.closeStart);
  if (!graphic || !captionRange || /\\caption(?![A-Za-z@*])/.test(source.slice(captionRange.commandTo, range.closeStart))) return null;
  const residual = source.slice(bodyStart, range.closeStart)
    .replace(source.slice(graphic.from, graphic.to), "")
    .replace(source.slice(captionRange.commandFrom, captionRange.commandTo), "")
    .replace(/\\label\s*\{[^{}]*\}/g, "")
    .replace(/\\centering\b/g, "");
  if (residual.trim()) return null;
  return { graphic, captionRange };
}

function parseStarredCaptionFigure(source, parseInline) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const range = latexEnvironment(source, leading);
  if (!range || !/^figure\*?$/.test(range.environment) || source.slice(range.end).trim()) return null;
  const bodyStart = optional(source, range.openEnd)?.to ?? range.openEnd;
  const parts = singleCaptionGraphic(source, range, bodyStart, "caption\\*");
  if (!parts) return null;
  const { graphic, captionRange } = parts;
  return makeFigure(source, "caption-starred", [captionRange], [graphic.src], parseInline, range.environment, [], [graphic.width]);
}

function parseWrapFigure(source, parseInline) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const range = latexEnvironment(source, leading);
  if (!range || range.environment !== "wrapfigure" || source.slice(range.end).trim()) return null;
  let at = range.openEnd;
  const lines = optional(source, at);
  if (!lines) return null;
  at = lines.to;
  const placement = group(source, at);
  const width = placement && group(source, placement.to);
  if (!placement || !width || !/^[rlio]$/.test(placement.value.trim())) return null;
  const imageWidth = cssWidth(width.value.trim());
  if (!imageWidth) return null;
  const bodyStart = width.to;
  const parts = singleCaptionGraphic(source, range, bodyStart, "caption");
  if (!parts) return null;
  const { graphic, captionRange } = parts;
  const side = /^(?:l|i)$/.test(placement.value.trim()) ? "left" : "right";
  const relativeImage = relativeDimension(graphic.widthSource);
  const relativeWrap = relativeDimension(width.value);
  const physicalImage = /^(\d+(?:\.\d+)?|\.\d+)(pt|mm|cm|in|em|ex)$/.exec(String(graphic.widthSource || "").trim());
  const physicalWrap = /^(\d+(?:\.\d+)?|\.\d+)(pt|mm|cm|in|em|ex)$/.exec(width.value.trim());
  const fittedImageWidth = relativeImage?.unit === "linewidth"
    ? `${Math.min(100, relativeImage.amount * 100)}%`
    : relativeImage && relativeWrap && relativeImage.unit === relativeWrap.unit
      ? `${Math.min(100, relativeImage.amount / relativeWrap.amount * 100)}%`
      : physicalImage && physicalWrap && physicalImage[2] === physicalWrap[2]
        ? `${Math.min(100, Number(physicalImage[1]) / Number(physicalWrap[1]) * 100)}%`
        : "100%";
  return makeFigure(source, `wrapfigure-${side}`, [captionRange], [graphic.src], parseInline, range.environment, [], [fittedImageWidth], {
    wrapSide: side,
    wrapWidth: imageWidth,
  });
}

function parseCaptionOfCenter(source, parseInline) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const range = latexEnvironment(source, leading);
  if (!range || range.environment !== "center" || source.slice(range.end).trim()) return null;
  const graphic = graphicSpan(source, range.openEnd, range.closeStart);
  const captionRange = caption(source, "captionof", range.openEnd, range.closeStart);
  if (!graphic || !captionRange) return null;
  let body = source.slice(range.openEnd, range.closeStart);
  const residual = body
    .replace(source.slice(graphic.from, graphic.to), "")
    .replace(source.slice(captionRange.commandFrom, captionRange.commandTo), "")
    .replace(/\\label\s*\{[^{}]*\}/g, "")
    .replace(/\\\\/g, "")
    .replace(/\\centering\b/g, "");
  if (residual.trim()) return null;
  return makeFigure(source, "captionof-center", [captionRange], [graphic.src], parseInline, "center", [], [graphic.width]);
}

function parseMinipages(source, range) {
  const result = [];
  const placement = optional(source, range.openEnd);
  let at = placement?.to ?? range.openEnd;
  while (at < range.closeStart) {
    const found = /\\begin\{minipage\}/g;
    found.lastIndex = at;
    const match = found.exec(source);
    if (!match || match.index >= range.closeStart) break;
    const minipage = latexEnvironment(source, match.index);
    if (!minipage || minipage.environment !== "minipage" || minipage.end > range.closeStart) return null;
    const image = graphicSpan(source, minipage.openEnd, minipage.closeStart);
    if (!image) return null;
    let prefixAt = optional(source, minipage.openEnd)?.to ?? minipage.openEnd;
    const width = group(source, prefixAt);
    if (!width || !/^(?:\d+(?:\.\d+)?|\.\d+)(?:\\(?:linewidth|textwidth|columnwidth)|(?:pt|mm|cm|in|em|ex))$/.test(width.value.trim())) return null;
    const prefix = source.slice(width.to, image.from).replace(/\\centering\b/g, "");
    if (prefix.trim()) return null;
    result.push({ image: image.src, imageWidth: image.width, width: width.value.trim(), from: minipage.start, to: minipage.end, bodyFrom: minipage.openEnd, bodyTo: minipage.closeStart });
    at = minipage.end;
  }
  return result.filter(item => item.image);
}

function parseMinipageFigure(source, parseInline) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const range = latexEnvironment(source, leading);
  if (!range || !/^figure\*?$/.test(range.environment) || source.slice(range.end).trim()) return null;
  const bodyStart = optional(source, range.openEnd)?.to ?? range.openEnd;
  const minipages = parseMinipages(source, range);
  const main = caption(source, "caption", bodyStart, range.closeStart);
  if (!minipages || minipages.length < 2 || !main) return null;
  let residual = source.slice(bodyStart, range.closeStart);
  for (const item of minipages) residual = residual.replace(source.slice(item.from, item.to), "");
  residual = residual.replace(source.slice(main.commandFrom, main.commandTo), "")
    .replace(/\\label\s*\{[^{}]*\}/g, "")
    .replace(/\\centering\b|\\hfill\b/g, "")
    .replace(/\\vspace\s*\{[^{}]*\}/g, "");
  if (residual.trim()) return null;
  const captions = [];
  for (const item of minipages) {
    const body = source.slice(item.bodyFrom, item.bodyTo);
    const graphic = graphicSpan(body, 0, body.length);
    const after = body.slice(graphic?.to || 0);
    if (!graphic || /\\/.test(after)) return null;
    const leading = /^\s*/.exec(after)[0];
    const trailing = /\s*$/.exec(after.slice(leading.length))[0];
    const visible = after.slice(leading.length, after.length - trailing.length);
    if (!visible) continue;
    const from = item.bodyFrom + graphic.to + leading.length;
    const to = from + visible.length;
    if (source.slice(from, to) !== visible) return null;
    captions.push({ from, to });
  }
  captions.push(main);
  const widths = minipages.map(item => cssWidth(item.width));
  return makeFigure(source, "multiple-minipage", captions, minipages.map(item => item.image), parseInline, range.environment, widths, minipages.map(item => item.imageWidth || "100%"));
}

function parseSubcaptionBoxes(source, range) {
  const boxes = [];
  const matcher = /\\subcaptionbox(?![A-Za-z@])/g;
  matcher.lastIndex = optional(source, range.openEnd)?.to ?? range.openEnd;
  while (true) {
    const match = matcher.exec(source);
    if (!match || match.index >= range.closeStart) break;
    const labelFrom = match.index;
    let at = match.index + match[0].length;
    const title = group(source, at);
    if (!title) return null;
    const label = /\\label\s*\{[^{}]*\}\s*$/.exec(title.value);
    const titleTo = title.to - 1 - (label?.[0].length || 0);
    at = title.to;
    const width = optional(source, at);
    if (!width) return null;
    const widthText = Number.isInteger(width.from) ? source.slice(width.from + 1, width.to - 1).trim() : "";
    const boxWidth = cssWidth(widthText);
    at = width.to;
    const body = group(source, at);
    const graphic = body && graphicSpan(source, body.from + 1, body.to - 1);
    if (!body || body.to > range.closeStart || !graphic) return null;
    boxes.push({ from: title.from + 1, to: titleTo, commandFrom: labelFrom, commandTo: body.to, src: graphic.src, width: boxWidth, imageWidth: graphic.width || "100%" });
    matcher.lastIndex = body.to;
  }
  return boxes.length >= 2 ? boxes : null;
}

function parseSubcaptionboxFigure(source, parseInline) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const range = latexEnvironment(source, leading);
  if (!range || !/^figure\*?$/.test(range.environment) || source.slice(range.end).trim()) return null;
  const bodyStart = optional(source, range.openEnd)?.to ?? range.openEnd;
  const boxes = parseSubcaptionBoxes(source, range);
  const main = caption(source, "caption", bodyStart, range.closeStart);
  if (!boxes || !main) return null;
  let residual = source.slice(bodyStart, range.closeStart);
  for (const box of boxes) residual = residual.replace(source.slice(box.commandFrom, box.commandTo), "");
  residual = residual.replace(source.slice(main.commandFrom, main.commandTo), "")
    .replace(/\\label\s*\{[^{}]*\}/g, "")
    .replace(/\\centering\b|\\hfill\b/g, "");
  if (residual.trim()) return null;
  return makeFigure(source, "subcaptionbox", [...boxes, main], boxes.map(box => box.src), parseInline, range.environment, boxes.map(box => box.width), boxes.map(box => box.imageWidth));
}

function parseTufteMarginFigure(source, parseInline) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const range = latexEnvironment(source, leading);
  if (!range || range.environment !== "marginfigure" || source.slice(range.end).trim()) return null;
  const parts = singleCaptionGraphic(source, range, range.openEnd, "caption");
  if (!parts) return null;
  return makeFigure(source, "tufte-marginfigure", [parts.captionRange], [parts.graphic.src], parseInline,
    range.environment, [], [parts.graphic.width || "100%"]);
}

export function parseLatexFigureLayout(source, parseInline) {
  if (typeof source !== "string") return null;
  return parseTufteMarginFigure(source, parseInline) || parseWrapFigure(source, parseInline) || parseStarredCaptionFigure(source, parseInline) || parseCaptionOfCenter(source, parseInline) || parseMinipageFigure(source, parseInline) || parseSubcaptionboxFigure(source, parseInline) || parseSubfloatFigure(source, { caption, graphicSpan, makeFigure, parseInline });
}
