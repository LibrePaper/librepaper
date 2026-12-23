import ignore from "ignore";

const pathFor = (folder) => `${folder.replace(/\/$/, "")}/.librepaperignore`;

/** @param {{ signal?: AbortSignal }} [options] */
export async function readDropboxIgnore(client, folder, listedFiles = undefined, { signal } = {}) {
  const files = listedFiles ?? await client.listFiles(folder, { signal });
  const file = files.find((entry) => entry.path.toLowerCase() === ".librepaperignore");
  if (!file) return { text: "", revision: null };
  const bytes = await client.download(pathFor(folder), file.rev, file.id, { signal });
  return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), revision: file.rev };
}

export async function saveDropboxIgnore(client, folder, text, revision) {
  const result = await client.upload(pathFor(folder), new TextEncoder().encode(text), revision);
  return { text, revision: result.rev };
}

export function ignoreMatcher(text) {
  const matcher = ignore().add(text);
  return (path) => path.toLowerCase() === ".librepaperignore" || matcher.ignores(path);
}
