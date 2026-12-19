import { previewTarget } from "../opening.js";

// In the read-only document pane, any available preview is enough, including
// a host document that includes the file or a preview locked elsewhere.
/** @param {string} path @param {string} locked @param {Record<string, string>} texts */
export function previewForReader(path, locked, texts) {
  return previewTarget({ open: path, locked, texts }).reason !== "none";
}

// A phone editor opening a file from Files can switch to source. Do so when
// the preview is unavailable or locked to a different file.
/** @param {string} path @param {string} locked @param {Record<string, string>} texts */
export function previewOnFileTap(path, locked, texts) {
  const target = previewTarget({ open: path, locked, texts });
  return Boolean(target.path) && (!locked || locked === path);
}
