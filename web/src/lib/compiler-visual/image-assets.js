import { dirname, resolvePath } from "../completion/paths.js";
import { toBase64, typeOf } from "../figures.js";

const raster = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);

const compilerImageSources = new WeakMap();

export function compilerImageSource(image) {
  return compilerImageSources.get(image) ?? image.getAttribute("src");
}

function imagePath(base, url) {
  try {
    const path = decodeURIComponent(url.trim().split(/[?#]/, 1)[0]);
    if (!path || /^(?:\/|[a-z][\w+.-]*:)|[\\\x00-\x1f\x7f]/i.test(path)) return null;
    const resolved = resolvePath(base, path);
    return resolved === ".." || resolved.startsWith("../") ? null : resolved;
  } catch {
    return null;
  }
}

// Only ask the asset store for raster bytes named in the current project.
// The rich renderer still sanitizes the output and permits only raster data URLs.
export async function resolveImageAssets(doc, main, digests, compilerAssets) {
  const targets = new Map(), base = dirname(main);
  for (const image of doc.body.querySelectorAll("img[src]")) {
    const path = imagePath(base, image.getAttribute("src") ?? "");
    if (!path || !Object.hasOwn(digests, path)) continue;
    const type = path.toLowerCase().endsWith(".avif") ? "image/avif" : typeOf(path);
    if (!raster.has(type)) continue;
    if (!targets.has(path)) targets.set(path, { type, images: [] });
    targets.get(path).images.push(image);
  }
  if (!targets.size) return;
  const wanted = Object.fromEntries([...targets.keys()].map(path => [path, digests[path]]));
  const held = await compilerAssets(wanted).catch(() => null);
  for (const [path, { type, images }] of targets) {
    const bytes = held?.assets?.[path];
    if (!(bytes instanceof Uint8Array) || !bytes.length) continue;
    const src = `data:${type};base64,${toBase64(bytes)}`;
    for (const image of images) {
      compilerImageSources.set(image, image.getAttribute("src"));
      image.setAttribute("src", src);
    }
  }
}
