// Weavon reads the images and other files a document names through a callback,
// and this decides which project path a name refers to. A name never leaves the
// project: an absolute path, or one that climbs above the project root, names
// nothing.

/// The project path that `path` names from the folder `folder` (the folder of
/// the document, "." at the root), or null when it names nothing in the project.
export function resolveIn(folder, path) {
  if (typeof path !== "string" || !path || path.startsWith("/")) return null;
  const segments = [];
  for (const part of `${folder}/${path}`.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") {
      segments.push(part);
    } else if (segments.length) {
      segments.pop();
    } else {
      return null;
    }
  }
  return segments.length ? segments.join("/") : null;
}
