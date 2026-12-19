// From the repository root with web dependencies installed:
// (cd web && bun run i18n) && node tools/test/browser-pilot.mjs
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requireChromiumExecutable } from "../../web/tests/helpers/browser-executable.mjs";

const web = new URL("../../web/", import.meta.url);
const requireWeb = createRequire(new URL("package.json", web));
const { build } = await import(pathToFileURL(requireWeb.resolve("vite")).href);
const { chromium } = requireWeb("playwright-core");
const executablePath = requireChromiumExecutable();
const cases = [
  { name: "dark", choice: "dark", palette: "nord", mode: "dark", preview: "pdf" },
  { name: "light", choice: "light", palette: "gruvbox", mode: "light", preview: "html" },
  { name: "system", choice: "system", palette: "flexoki", mode: "light", preview: "pdf" },
];
const baseline = { choice: "system", mode: "light", palette: "librepaper", preview: "html", cookie: "" };
const fresh = { reuseBundle: false, reuseBrowser: false };
const sharedBundle = { reuseBundle: true, reuseBrowser: false };
const sharedBrowser = { reuseBundle: false, reuseBrowser: true };
const shared = { reuseBundle: true, reuseBrowser: true };
const passes = [
  { order: cases, modes: [fresh, sharedBundle, sharedBrowser, shared] },
  { order: [...cases].reverse(), modes: [shared, sharedBrowser, sharedBundle, fresh] },
];

const temporary = await mkdtemp(join(tmpdir(), "librepaper-browser-pilot-"));
const entry = join(temporary, "entry.js");
const output = join(temporary, "bundle");
let bundle;
const server = createServer((request, response) => {
  response.setHeader("cache-control", "no-store");
  if (request.url === "/fixture.js" && bundle) {
    response.setHeader("content-type", "text/javascript");
    response.end(bundle);
  } else if (request.url === "/") {
    response.setHeader("content-type", "text/html");
    response.end('<!doctype html><html><head><script>window.initialKeys = localStorage.length</script><script type="module" src="/fixture.js"></script></head><body></body></html>');
  } else {
    response.writeHead(404).end();
  }
});

async function time(phases, phase, action) {
  const start = performance.now();
  try {
    return await action();
  } finally {
    phases[phase].push(performance.now() - start);
  }
}

async function buildFixture() {
  await build({
    configFile: false,
    root: fileURLToPath(web),
    publicDir: false,
    logLevel: "error",
    build: {
      outDir: output,
      emptyOutDir: true,
      lib: { entry, formats: ["es"], fileName: () => "fixture.js" },
    },
  });
  bundle = await readFile(join(output, "fixture.js"));
}

async function runCase(page, origin, scenario, identities) {
  const response = await page.goto(origin);
  assert.equal(response?.status(), 200);
  await page.waitForFunction(() => Boolean(window.pilot));
  assert.deepEqual(await page.evaluate(() => window.pilot.snapshot()), baseline, scenario.name);
  assert.equal(await page.evaluate(() => window.initialKeys), 0, scenario.name);
  const identity = await page.evaluate(() => window.pilot.identity());
  assert.ok(identity && !identities.has(identity), `${scenario.name}: reused anonymous identity`);
  identities.add(identity);

  await page.evaluate((settings) => window.pilot.apply(settings), scenario);
  const expected = {
    choice: scenario.choice,
    mode: scenario.mode,
    palette: scenario.palette,
    preview: scenario.preview,
    cookie: `pilot=${scenario.name}`,
  };
  assert.deepEqual(await page.evaluate(() => window.pilot.snapshot()), expected, scenario.name);
  assert.equal((await page.reload())?.status(), 200);
  await page.waitForFunction(() => Boolean(window.pilot));
  assert.deepEqual(await page.evaluate(() => window.pilot.snapshot()), expected, scenario.name);
  assert.equal(await page.evaluate(() => window.pilot.identity()), identity, scenario.name);
}

async function runMode(mode, order, origin, identities) {
  const start = performance.now();
  const phases = {
    viteBuild: [],
    chromiumLaunch: [],
    contextAndPage: [],
    caseAndReload: [],
    contextClose: [],
    chromiumClose: [],
  };
  const launch = () => time(phases, "chromiumLaunch", () => chromium.launch({ executablePath, headless: true }));
  const close = (browser) => time(phases, "chromiumClose", () => browser.close());
  let worker;
  try {
    if (mode.reuseBundle) await time(phases, "viteBuild", buildFixture);
    if (mode.reuseBrowser) worker = await launch();
    for (const scenario of order) {
      if (!mode.reuseBundle) await time(phases, "viteBuild", buildFixture);
      const browser = worker ?? await launch();
      try {
        let context;
        try {
          const page = await time(phases, "contextAndPage", async () => {
            context = await browser.newContext({ colorScheme: "light" });
            return context.newPage();
          });
          await time(phases, "caseAndReload", () => runCase(page, origin, scenario, identities));
        } finally {
          if (context) await time(phases, "contextClose", () => context.close());
        }
      } finally {
        if (!worker) await close(browser);
      }
    }
  } finally {
    if (worker) await close(worker);
  }
  return {
    ...mode,
    caseOrder: order.map(({ name }) => name),
    elapsedMs: performance.now() - start,
    phases: Object.fromEntries(Object.entries(phases).map(([phase, samplesMs]) => [
      phase, { count: samplesMs.length, totalMs: samplesMs.reduce((sum, ms) => sum + ms, 0), samplesMs },
    ])),
  };
}

try {
  await writeFile(entry, `
    import * as theme from ${JSON.stringify(fileURLToPath(new URL("src/lib/theme.js", web)))};
    import * as preferences from ${JSON.stringify(fileURLToPath(new URL("src/lib/build-preferences.js", web)))};
    const scope = { user: "pilot" };
    theme.start();
    window.pilot = {
      identity: preferences.anonymousIdentity,
      snapshot() {
        return {
          choice: theme.choice(),
          mode: document.documentElement.dataset.mode,
          palette: document.documentElement.dataset.palette,
          preview: preferences.readDefaultPreview(scope, "latex"),
          cookie: document.cookie,
        };
      },
      apply({ name, choice, palette, preview }) {
        theme.setChoice(choice);
        theme.setPalette(palette);
        preferences.writeDefaultPreview(scope, "latex", preview);
        document.cookie = "pilot=" + name + "; path=/";
      },
    };
  `);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const identities = new Set();
  const runs = [];
  for (const { order, modes } of passes) {
    for (const mode of modes) runs.push(await runMode(mode, order, origin, identities));
  }
  console.log(JSON.stringify({
    command: "(cd web && bun run i18n) && node tools/test/browser-pilot.mjs",
    nodeVersion: process.version,
    executablePath,
    timingNotes: "One Node process and HTTP origin; Vite builds run in-process. Every case gets a fresh Chromium context. Elapsed time excludes fixture source generation and server startup.",
    runs,
  }, null, 2));
} finally {
  try {
    if (server.listening) await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
