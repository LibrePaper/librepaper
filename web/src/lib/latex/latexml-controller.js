// Installed only beside the verified controller with the snapshot ABI below.
export function latexmlControllerExtension(source) {
  const markers = ["function warmFilesCurrent()", "function restoreWarm()", "function warmUp(preamble, name)", "function writeFile(path, body)", "const projectFiles = new Map()", "function clearWorkDirectory(", "function nonMainFiles()", "function sameBytes(", "function dropWarm()", "function projectPath(", "function projectSourcePath(", "function normalizeProjectPath(", "let moduleInstance", "let warmState", "const WORK_ROOT", "const OUTPUT_ROOT"];
  if (!markers.every((marker) => source.includes(marker))) return "";
  return CONTROLLER_EXTENSION;
}

const CONTROLLER_EXTENSION = String.raw`
;(function () {
  const originalWarmUp = warmUp;
  const originalCurrent = warmFilesCurrent;
  const originalRestore = restoreWarm;
  let dependencies = null;
  warmUp = function (preamble, name) {
    const fs = moduleInstance.FS;
    dependencies = null;
    if (!fs || typeof fs.open !== "function") return originalWarmUp(preamble, name);
    const opened = new Set();
    const open = fs.open;
    fs.open = function (path, flags, ...args) {
      const stream = open.call(this, path, flags, ...args);
      // Numeric O_ACCMODE: read-only and read/write both consume input.
      const reads = typeof flags === "string" ? flags.includes("r") || flags.includes("+") : (flags & 3) !== 1;
      if (reads) {
        let absolute = stream?.path;
        if (!absolute && typeof path === "string") absolute = path.startsWith("/") ? path : fs.cwd() + "/" + path;
        if (typeof absolute === "string") {
          const relative = projectSourcePath("/" + normalizeProjectPath(absolute));
          if (relative && projectFiles.has(relative)) opened.add(relative);
        }
      }
      return stream;
    };
    try {
      const ok = originalWarmUp(preamble, name);
      if (ok) dependencies = opened;
      return ok;
    } finally {
      fs.open = open;
    }
  };
  warmFilesCurrent = function () {
    if (!dependencies) return originalCurrent();
    const current = nonMainFiles();
    if (current.size !== warmState.files.size) return false;
    for (const [path, bytes] of current) {
      const warmed = warmState.files.get(path);
      if (!warmed || (dependencies.has(path) && !sameBytes(warmed, bytes))) return false;
    }
    return true;
  };
  restoreWarm = function () {
    const changed = [];
    for (const [path, bytes] of projectFiles) {
      const before = warmState.files.get(path);
      if (!before || !sameBytes(before, bytes)) changed.push([path, bytes]);
    }
    originalRestore();
    for (const [path, bytes] of changed) writeFile(path, bytes);
  };
  const dispatch = self.onmessage;
  self.onmessage = function (event) {
    if (event.data?.cmd !== "retain") return dispatch.call(this, event);
    try {
      const keep = new Set(event.data.keep.map(projectPath));
      clearWorkDirectory(OUTPUT_ROOT);
      const removed = [...projectFiles.keys()].filter((path) => !keep.has(path));
      if (removed.length) {
        const retained = [...projectFiles].filter(([path]) => keep.has(path));
        dropWarm();
        dependencies = null;
        moduleInstance._clear_files();
        clearWorkDirectory();
        for (const path of removed) projectFiles.delete(path);
        for (const [path, bytes] of retained) writeFile(path, bytes);
      }
      self.postMessage({ cmd: "retain", result: "ok", dirty: [] });
    } catch (error) {
      self.postMessage({ cmd: "retain", result: "failed", error: String(error) });
    }
  };
})();
`;
