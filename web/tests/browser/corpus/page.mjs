import { sha256Hex } from "../../../src/lib/digest.js";
import { renderPreview } from './preview.mjs';
import { summarizePreview } from './preview.mjs';
import { inspectVisual, cleanup } from './visual.mjs';
import { compare } from './compare.mjs';

window.inspectCase = async (tree, format) => {
  const assets = Object.fromEntries(Object.entries(tree.assets ?? {}).map(([path, encoded]) => {
    const binary = atob(encoded);
    return [path, Uint8Array.from(binary, (char) => char.charCodeAt(0))];
  }));
  const digests = Object.fromEntries(await Promise.all(Object.entries(assets)
    .map(async ([path, bytes]) => [path, await sha256Hex(bytes)])));
  const input = { ...tree, assets, digests };
  cleanup();
  document.querySelector('#preview').srcdoc = '';
  let preview;
  let result;
  try {
    const started = performance.now();
    result = await renderPreview(input, format);
    preview = { ...summarizePreview(result), ms: performance.now() - started };
    const frame = document.querySelector('#preview');
    frame.srcdoc = result.html || '';
  } catch (error) {
    preview = { status: 'error', error: String(error) };
  }
  let visual;
  let comparison;
  try {
    visual = await inspectVisual(input, format, result);
  } catch (error) {
    visual = { status: 'error', error: String(error) };
  }
  try {
    if (result?.html && visual?.status !== 'error') comparison = compare(result.html, document.querySelector('#visual'));
    else comparison = { status: 'skipped' };
  } catch (error) {
    comparison = { status: 'error', error: String(error) };
  }
  return { preview, visual, comparison };
};
