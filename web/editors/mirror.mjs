import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";

/**
 * The editor cache is deliberately a boring directory mirror.  This module
 * does not follow links and only replaces a file after checking the copy it
 * wrote last time.  That matters when a user has a shell or another editor
 * open beside Neovim: a reconnect must not silently discard that work.
 */

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function cleanRelativePath(value) {
  if (typeof value !== "string" || value.length === 0 || value.includes("\0")) {
    throw new Error("invalid project path");
  }
  const normal = value.replaceAll("\\", "/");
  if (normal.startsWith("/") || /^[A-Za-z]:\//.test(normal)) throw new Error("project path is absolute");
  const pieces = normal.split("/");
  if (pieces.some((part) => part === "" || part === "." || part === "..")) throw new Error("project path escapes the project root");
  return pieces.join("/");
}

async function directory(root, path) {
  await mkdir(root, { recursive: true });
  const parts = path ? path.split("/") : [];
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`project path component is not a directory: ${part}`);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      await mkdir(current);
    }
  }
}

async function regularFile(path) {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink()) throw new Error("refusing to follow a project symlink");
    if (!info.isFile()) throw new Error("project mirror target is not a regular file");
    return await readFile(path);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

/** @param {{root: string, notify?: (method: string, params: object) => void}} options */
export function createMirror({ root, notify = () => {} }) {
  if (typeof root !== "string" || !isAbsolute(root)) throw new Error("mirror root must be absolute");
  const known = new Map();
  let paths = new Set();
  const manifest = `${root}.librepaper-manifest.json`;
  const ready = readFile(manifest, "utf8").then((value) => {
    try {
      const saved = JSON.parse(value);
      for (const [path, hash] of Object.entries(saved?.known || {})) if (typeof hash === "string") known.set(path, hash);
      if (Array.isArray(saved?.paths)) paths = new Set(saved.paths.filter((path) => typeof path === "string"));
    } catch {
      // A torn or old manifest never authorizes an overwrite.  Existing files
      // are treated as unmanaged until a fresh successful write records them.
    }
  }, (error) => {
    if (error?.code !== "ENOENT") report(`could not read mirror manifest: ${error?.message || error}`);
  });
  let queue = ready;

  const report = (message) => notify("status", { state: "error", message });
  const saveManifest = async () => {
    const body = JSON.stringify({ version: 1, known: Object.fromEntries(known), paths: [...paths] });
    const temporary = `${manifest}.${process.pid}-${randomBytes(6).toString("hex")}`;
    try {
      await writeFile(temporary, body, { flag: "wx", mode: 0o600 });
      await rename(temporary, manifest);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  };
  const targetFor = (projectPath) => {
    const clean = cleanRelativePath(projectPath);
    const target = join(root, ...clean.split("/"));
    const back = relative(root, target).replaceAll("\\", "/");
    if (back === ".." || back.startsWith("../") || back.includes("/../")) throw new Error("project path escapes the project root");
    return { clean, target };
  };

  async function put(projectPath, bytes) {
    const { clean, target } = targetFor(projectPath);
    const body = Buffer.from(bytes);
    const parent = dirname(relative(root, target)).replaceAll("\\", "/");
    await directory(root, parent === "." ? "" : parent);
    const old = await regularFile(target);
    const oldDigest = old && digest(old);
    const previous = known.get(clean);
    if (old && (!previous || oldDigest !== previous)) {
      report(`external change kept out of ${clean}`);
      return false;
    }
    const nextDigest = digest(body);
    if (oldDigest === nextDigest) {
      known.set(clean, nextDigest);
      return true;
    }
    const temporary = `${target}.librepaper-${process.pid}-${randomBytes(6).toString("hex")}`;
    try {
      await writeFile(temporary, body, { flag: "wx", mode: 0o600 });
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
    known.set(clean, nextDigest);
    await saveManifest();
    return true;
  }

  async function remove(projectPath) {
    const { clean, target } = targetFor(projectPath);
    const old = await regularFile(target);
    if (!old) {
      known.delete(clean);
      return true;
    }
    const previous = known.get(clean);
    if (!previous || digest(old) !== previous) {
      report(`external change kept out of ${clean}`);
      return false;
    }
    await rm(target, { force: true });
    known.delete(clean);
    await saveManifest();
    return true;
  }

  const schedule = (job) => {
    queue = queue.then(job, job).catch((error) => {
      report(`could not update project mirror: ${error?.message || error}`);
    });
    return queue;
  };

  /** @param {Array<{path: string, kind: "text"|"asset", text?: string, sha?: string}>} entries @param {(sha: string) => Promise<Uint8Array>} [fetchAsset] */
  async function sync(entries, fetchAsset) {
    const current = new Set();
    for (const entry of entries) {
      const { clean } = targetFor(entry.path);
      current.add(clean);
      if (entry.kind === "text") {
        await put(clean, new TextEncoder().encode(entry.text || ""));
      } else if (entry.sha && fetchAsset) {
        try {
          const existing = await regularFile(join(root, ...clean.split("/")));
          if (existing && known.get(clean) === entry.sha && digest(existing) === entry.sha.toLowerCase()) continue;
          const bytes = await fetchAsset(entry.sha);
          // Asset digests are content addresses.  A bad server response is
          // skipped rather than making the text workspace unusable.
          if (/^[a-f0-9]{64}$/i.test(entry.sha) && digest(bytes) !== entry.sha.toLowerCase()) {
            report(`asset integrity check failed for ${clean}`);
            continue;
          }
          await put(clean, bytes);
        } catch (error) {
          report(`could not mirror ${clean}: ${error?.message || error}`);
        }
      }
    }
    for (const old of paths) if (!current.has(old)) await remove(old);
    paths = current;
    await saveManifest();
  }

  return {
    /** @param {Array<{path: string, kind: "text"|"asset", text?: string, sha?: string}>} entries @param {(sha: string) => Promise<Uint8Array>} [fetchAsset] */
    sync(entries, fetchAsset) {
      return schedule(() => sync(entries, fetchAsset));
    },
    /** @param {{path: string, kind: "text"|"asset", text?: string, sha?: string}} entry @param {(sha: string) => Promise<Uint8Array>} [fetchAsset] */
    update(entry, fetchAsset) {
      return schedule(async () => {
        if (entry.kind === "text") await put(entry.path, new TextEncoder().encode(entry.text || ""));
        else if (entry.sha && fetchAsset) await put(entry.path, await fetchAsset(entry.sha));
        paths.add(cleanRelativePath(entry.path));
        await saveManifest();
      });
    },
    remove(path) {
      return schedule(() => remove(path));
    },
    flush() {
      return queue;
    },
  };
}
