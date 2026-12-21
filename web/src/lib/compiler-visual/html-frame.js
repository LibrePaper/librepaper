import { dirname, resolvePath } from "../completion/paths.js";

export function projectFrameSource(reference, { main, texts }) {
  try {
    const path = decodeURIComponent((reference ?? "").trim().split(/[?#]/, 1)[0]);
    if (!path || !/\.html?$/i.test(path) || /^(?:\/|[a-z][\w+.-]*:)|[\\\x00-\x1f\x7f]/i.test(path)) return null;
    const resolved = resolvePath(dirname(main), path);
    if (resolved.startsWith("../") || !Object.hasOwn(texts, resolved)) return null;
    return typeof texts[resolved] === "string" ? texts[resolved] : null;
  } catch {
    return null;
  }
}
