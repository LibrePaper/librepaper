// These tests drive the built shell, and a stale build tests code that is no longer there.
// Fail loudly when web/dist is older than its inputs instead of testing old code.
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const WEB = fileURLToPath(new URL("../../", import.meta.url));

const OUTPUTS = ["dist/index.html", "dist/viewer.html", "dist/frame.js"];
const INPUT_DIRS = ["src", "pages", "messages", "project.inlang"];
const INPUT_FILES = ["vite.config.js", "vite.frame.config.js"];
// The documentation site is built on its own and is not part of web/dist.
// Paraglide's output is generated from messages/ and project.inlang, which are
// inputs above. `bun run check` and `check:types` regenerate it, so counting it
// made a fresh build look stale in the middle of `make check`. The Makefile
// leaves it out of the build's inputs for the same reason. Inlang's cache is
// also generated during test-time compilation, so it is not a build input.
const NOT_INPUTS = [join(WEB, "src", "site"), join(WEB, "src", "lib", "paraglide"), join(WEB, "project.inlang", "cache")];
const isNotInput = (file) => NOT_INPUTS.some((skip) => file === skip || file.startsWith(skip + sep));

export function assertFreshDist(label) {
  const built = OUTPUTS.map((path) => join(WEB, path))
    .filter((path) => existsSync(path))
    .map((path) => statSync(path).mtimeMs);
  if (built.length === 0) return;
  const buildTime = Math.min(...built);

  let newest = null;
  let newestTime = -Infinity;
  const consider = (file) => {
    const time = statSync(file).mtimeMs;
    if (time > newestTime) {
      newest = file;
      newestTime = time;
    }
  };

  for (const dir of INPUT_DIRS) {
    const root = join(WEB, dir);
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      const file = join(entry.parentPath, entry.name);
      if (entry.isDirectory() || isNotInput(file)) continue;
      consider(file);
    }
  }
  for (const file of INPUT_FILES) consider(join(WEB, file));

  if (newestTime > buildTime) {
    throw new Error(`${label}: web/dist is older than ${relative(WEB, newest)}; run \`bun run build\` in web/ first`);
  }
}
