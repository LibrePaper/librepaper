import { dirname, resolvePath } from "../completion/paths.js";
import { sha256Hex } from "../digest.js";
import { toBase64, typeOf } from "../figures.js";

const raster = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);

const compilerImageSources = new WeakMap();
// A redraw often sees the same verified project asset. Retain its data URL so
// base64 conversion stays off the hot path while the document is being typed.
const encodedAssets = new WeakMap();
const MAX_ENCODED_BYTES = 16 * 1024 * 1024;
const validDigest = digest => typeof digest === "string" && /^[a-f0-9]{64}$/i.test(digest);

function assetCache(loader) {
  if (typeof loader !== "function") return null;
  let cache = encodedAssets.get(loader);
  if (!cache) {
    cache = { entries: new Map(), bytes: 0 };
    encodedAssets.set(loader, cache);
  }
  return cache;
}

function encodedAsset(digest, type, bytes, cache) {
  const src = `data:${type};base64,${toBase64(bytes)}`;
  if (!cache || !validDigest(digest)) return src;
  const old = cache.entries.get(digest);
  if (old?.type === type) return old.src;
  const size = src.length;
  if (old) cache.bytes -= old.size;
  if (old) cache.entries.delete(digest);
  while (cache.entries.size && cache.bytes + size > MAX_ENCODED_BYTES) {
    const oldest = cache.entries.keys().next().value;
    cache.bytes -= cache.entries.get(oldest).size;
    cache.entries.delete(oldest);
  }
  if (size <= MAX_ENCODED_BYTES) {
    cache.entries.set(digest, { type, src, size });
    cache.bytes += size;
  }
  return src;
}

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
  const cache = assetCache(compilerAssets);
  // Hold this page's hits through the render. Encoding a large new image
  // can evict a later hit before its DOM node is reached.
  const hits = new Map(), missing = Object.create(null);
  for (const [path, { type }] of targets) {
    const digest = digests[path];
    const cached = validDigest(digest) && cache?.entries.get(digest);
    if (cached?.type === type) hits.set(path, cached.src);
    else missing[path] = digest;
  }
  const held = Object.keys(missing).length
    ? await compilerAssets(missing).catch(() => null)
    : { assets: Object.create(null) };
  for (const [path, { type, images }] of targets) {
    const bytes = held?.assets?.[path];
    let src = hits.get(path);
    if (!src) {
      if (!(bytes instanceof Uint8Array) || !bytes.length) continue;
      // The caller normally obtains bytes through a digest-verified asset
      // store, but do not let an unverified string key poison this cache.
      const verified = validDigest(digests[path]) && await sha256Hex(bytes).then(actual => actual.toLowerCase() === digests[path].toLowerCase()).catch(() => false);
      src = encodedAsset(verified ? digests[path] : null, type, bytes, cache);
    }
    for (const image of images) {
      compilerImageSources.set(image, image.getAttribute("src"));
      image.setAttribute("src", src);
    }
  }
}
