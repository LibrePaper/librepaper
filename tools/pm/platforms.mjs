import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const entry = resolve(root, "web/tests/browser/prosemirror-browser.mjs");
const browsers = (process.env.LIBREPAPER_PM_BROWSERS || "chromium,firefox,webkit").split(",").map(x => x.trim()).filter(Boolean);
for (const browser of browsers) {
  const result = spawnSync(process.execPath, [entry], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, LIBREPAPER_PM_PLATFORM: browser, LIBREPAPER_PM_PLATFORM_CASES: "1" },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
}
