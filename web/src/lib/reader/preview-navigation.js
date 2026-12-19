import { formatOf, previewFormatOf } from "../formats.js";
import { documentPlaceFor, sourcePlaceFor, sourcePlaceInTree } from "../sync.js";
import { lineAt, offsetOfLine } from "../synctex.js";

// A caret in the editor can be located by line in a LaTeX PDF, or by
// matching its surrounding words to the text reported by the frame.
export function previewLocationForSource({
  sourceText, sourceOffset, docText, format, openPath, synctex, flash,
}) {
  if (format === "latex" && synctex) {
    const precise = synctex.forward(openPath, lineAt(sourceText, sourceOffset));
    if (precise) {
      return { type: "synctex-locate", page: precise.page, x: precise.x, y: precise.y };
    }
  }
  const place = documentPlaceFor(sourceText, sourceOffset, docText, format);
  return place ? { type: "locate", start: place.at, length: place.length, flash } : null;
}

// SyncTeX can only place a LaTeX PDF point in a file the session can identify.
export function sourceLineForPdf(point, format, synctex, session) {
  if (!point || format !== "latex" || !synctex) return null;
  const precise = synctex.inverse(Number(point.page), Number(point.x), Number(point.y));
  const id = precise && session.idOf(precise.path);
  return id ? { id, line: precise.line } : null;
}

// Single clicks and phone reading-position replies move within the open
// file. Only the latter can widen a text match beyond the requested words.
export function sourceOffsetForPreview({
  offset, pdfPoint, docText, openFile, sourceFormat, session, text, synctex, exact,
}) {
  if (typeof text !== "string") return null;
  const precise = sourceLineForPdf(pdfPoint, sourceFormat, synctex, session);
  if (precise && precise.id === openFile) return offsetOfLine(text, precise.line);
  if (offset === null || offset === undefined) return null;
  const openPath = session?.paths?.get(openFile) || "";
  const format = openPath ? formatOf(openPath) : sourceFormat;
  return sourcePlaceFor(docText, Number(offset) || 0, text, format, { exact });
}

// An explicit jump can look beyond the open file and switch to its match.
export function sourceTextTarget(docText, offset, tree, session, openFile) {
  const found = sourcePlaceInTree(docText, offset, tree, {
    open: session?.paths?.get(openFile) || "",
    formatOf: previewFormatOf,
  });
  return found ? { id: session.idOf(found.path), at: found.at } : null;
}
