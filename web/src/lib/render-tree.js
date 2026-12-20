// Capture the source and its figure manifest together, before either can change.
/** @param {{texts?: Record<string, string>, digests?: Record<string, string>}} tree */
export function captureRenderMaps(tree) {
  return { texts: { ...tree.texts }, digests: { ...tree.digests } };
}

// Capture before the first await. The live session and renderer never share
// mutable text maps, file metadata or asset buffers with a candidate.
/** @typedef {{main?: string, texts?: Record<string, string>, digests?: Record<string, string>, files?: Record<string, {kind?: string, sha?: string, size?: number}>, settings?: Record<string, unknown>, assets?: Record<string, Uint8Array<ArrayBufferLike>>, urls?: Record<string, string>}} PreviewTree */
/** @typedef {Required<Pick<PreviewTree, "texts"|"digests"|"files"|"assets"|"urls">> & PreviewTree} CapturedPreviewTree */
/** @param {PreviewTree} tree @returns {CapturedPreviewTree} */
export function capturePreviewTree(tree) {
  return {
    main: tree.main,
    ...captureRenderMaps(tree),
    files: Object.fromEntries(Object.entries(tree.files || {}).map(([path, entry]) => [path, { ...entry }])),
    settings: tree.settings ? { ...tree.settings } : undefined,
    assets: Object.fromEntries(Object.entries(tree.assets || {}).map(([path, bytes]) => [path, new Uint8Array(bytes).slice()])),
    urls: { ...(tree.urls || {}) },
  };
}

/** @typedef {{assets: Record<string, Uint8Array<ArrayBufferLike>>, urls: Record<string, string>}} RenderFigures */

/**
 * Commit gathered figures to the captured tree after the caller's cancellation
 * check. Both diagnostics and the exact render refer to this same tree object.
 * @param {Partial<RenderFigures>} tree
 * @param {RenderFigures} figures
 */
export function attachRenderFigures(tree, figures) {
  tree.assets = figures.assets;
  tree.urls = { ...tree.urls, ...figures.urls };
}
