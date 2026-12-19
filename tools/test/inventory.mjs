// These groups describe the current entry points. A new deployment scenario
// must declare its prerequisites and which runner, if any, selects it.
import { globSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const integration = {
  local: [
    "bibliography-wasm.mjs", "build-local.mjs", "calepin-draft.mjs",
    "history-source.mjs", "insert-latex-render.mjs", "insert-markdown-render.mjs",
    "insert-quarto-render.mjs", "insert-typst-render.mjs", "latex-controller.mjs",
    "latex-html.mjs", "latex-local.mjs", "latex-resources.mjs", "local-service.mjs",
    "needs.mjs", "org-render.mjs", "pandoc-wasm.mjs", "renderer-wasm.mjs",
    "renderer-worker.mjs", "renderers-local-build.mjs", "symbols-typst.mjs",
    "sync.js", "templates-render.mjs", "texyon-routing.mjs",
    "typst-embedded-fonts.mjs", "typst-pdf.mjs",
  ],
  deployment: [
    "agent-bridge.mjs", "agent-token.mjs", "agent-withdraw.mjs", "lp-helper.mjs",
    "pending-budget-recovery.mjs", "slow-subscriber-recovery.mjs",
    "sync-cli.mjs", "templates-http.mjs", "tracked-changes.mjs",
  ],
  mixed: ["backups-authorization.mjs"],
};

const e2e = {
  suite: [
    "browser-smoke.mjs", "connect-browser.mjs", "git-reader-browser.mjs",
    "history-browser.mjs", "quarto-publish.mjs", "track-changes-browser.mjs",
  ],
  standalone: [
    "latex-e2e.mjs", "visual-review-browser.mjs", "visual-trial-browser.mjs",
    "workspace-cross-version.mjs", "workspace-layout.mjs",
    "workspace-offline-revocation.mjs", "workspace-offline-role.mjs",
    "workspace-offline.mjs", "workspace-popout.mjs", "workspace-rollback.mjs",
  ],
};

const optionalBrowserPrerequisites = {
  "live-preview-browser.mjs": "LaTeXML mirror, LIBREPAPER_BIN and OpenSSL for a local mirror",
  "paper-latex-browser.mjs": "LATEXML_MIRROR_URL",
  "transport-browser.mjs": "Built binary and PostgreSQL for deployment cases",
};

export function inventory(cwd = resolve(import.meta.dirname, "../..")) {
  const files = (pattern) => globSync(pattern, { cwd, exclude: ["**/node_modules/**"] }).map(path => path.replaceAll("\\", "/")).sort();
  const entries = new Map();
  const errors = [];

  function add(path, suite, commands, ci, expectedSkip) {
    if (entries.has(path)) errors.push(`duplicate classification: ${path}`);
    entries.set(path, { path, suite, commands, ci, ...(expectedSkip && { expectedSkip }) });
  }

  function classify(directory, groups, describe) {
    const found = new Set(files(`${directory}/**/*.{js,mjs,cjs,ts,mts,cts}`));
    for (const [group, names] of Object.entries(groups)) {
      for (const name of names) {
        const path = `${directory}/${name}`;
        if (!found.delete(path) && !entries.has(path)) errors.push(`missing test: ${path}`);
        add(path, ...describe(group, name));
      }
    }
    for (const path of found) errors.push(`unclassified test: ${path}`);
  }

  classify("web/tests/integration", integration, (group) => group === "local"
    ? ["integration-local", ["make test-web-unit"], "test"]
    : [`integration-${group}`, ["make test-web-unit", "tools/test/suite integration"], null,
      "Deployment cases skip without the binary and a PostgreSQL URL in make test"]);
  classify("web/tests/e2e", e2e, (group, name) => [
    `e2e-${group}`,
    group === "standalone" ? [`node web/tests/e2e/${name}`] : [
      "tools/test/suite e2e",
      ...(name === "browser-smoke.mjs" ? ["tools/test/suite smoke"] : []),
    ],
    null,
  ]);

  for (const path of files("web/tests/unit/*.{mjs,js}")) {
    add(path, "web-unit", ["make test-web-unit"], "test");
  }
  for (const path of files("web/tests/browser/*.mjs")) {
    const prerequisite = optionalBrowserPrerequisites[path.split("/").at(-1)];
    add(path, "browser", ["tools/test/suite browser"], "browser", prerequisite);
  }
  for (const path of files(["tools/**/*.test.mjs", "web/tools/*.test.mjs"])) {
    add(path, "tools", ["make test-tools"], "test");
  }
  for (const path of files("web/editors/*.test.mjs")) {
    add(path, "bridge", [`node --experimental-transform-types --import ./web/tests/helpers/ts-resolve.mjs --test ${path}`], null);
  }
  for (const path of files("tools/dev/windows-vm.check.mjs")) {
    add(path, "platform", ["tools/test/suite windows-vm"], null);
  }

  const tests = [...entries.values()].sort((a, b) => a.path.localeCompare(b.path, "en"));
  const counts = {};
  for (const { suite } of tests) counts[suite] = (counts[suite] ?? 0) + 1;
  return {
    counts, tests, errors,
    overlaps: tests.filter(({ commands }) => commands.length > 1).map(({ path }) => path),
    ciGaps: tests.filter(({ ci, expectedSkip }) => !ci || expectedSkip).map(({ path }) => path),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const report = inventory();
  switch (process.argv[2]) {
    case "--json":
      console.log(JSON.stringify(report, null, 2));
      break;
    case "integration":
      if (!report.errors.length) {
        const paths = report.tests.filter(({ suite }) =>
          suite === "integration-deployment" || suite === "integration-mixed");
        console.log(paths.map(({ path }) => path).join("\n"));
      }
      break;
    case undefined:
      for (const [suite, count] of Object.entries(report.counts)) console.log(`${suite}: ${count}`);
      for (const { suite, path } of report.tests) console.log(`${suite.padEnd(24)} ${path}`);
      console.log(`Runner overlaps (${report.overlaps.length}):\n${report.overlaps.join("\n")}`);
      console.log(`CI coverage gaps (${report.ciGaps.length}):\n${report.ciGaps.join("\n")}`);
      break;
    default:
      report.errors.push("usage: node tools/test/inventory.mjs [--json|integration]");
  }
  for (const error of report.errors) console.error(error);
  if (report.errors.length) process.exitCode = 1;
}
