// These groups describe the current entry points. A new deployment scenario
// must declare its prerequisites and which runner, if any, selects it.
import { globSync } from "node:fs";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const integration = {
  local: [
    "bibliography-wasm.mjs", "build-local.mjs", "calepin-draft.mjs", "converter-wasm.mjs",
    "history-source.mjs", "insert-latex-render.mjs", "insert-markdown-render.mjs",
    "insert-quarto-render.mjs", "insert-typst-render.mjs", "latex-controller.mjs",
    "latex-html.mjs", "latex-local.mjs", "latex-resources.mjs",
    "needs.mjs", "org-render.mjs", "renderer-wasm.mjs",
    "renderer-worker.mjs", "renderers-local-build.mjs", "symbols-typst.mjs",
    "sync.js", "templates-render.mjs", "texyon-routing.mjs",
    "typst-embedded-fonts.mjs", "typst-pdf.mjs",
  ],
  deployment: [
    "agent-bridge.mjs", "agent-token.mjs", "agent-withdraw.mjs", "branch-sync.mjs", "lp-helper.mjs",
    "pending-budget-recovery.mjs", "slow-subscriber-recovery.mjs",
    "sync-cli.mjs", "templates-http.mjs", "tracked-changes.mjs",
  ],
  mixed: ["backups-authorization.mjs", "local-service.mjs"],
};

const e2e = {
  suite: [
    "browser-smoke.mjs", "history-browser.mjs", "track-changes-browser.mjs",
    "quarto-publish.mjs", "connect-browser.mjs",
  ],
  workspace: [
    "workspace-layout.mjs", "workspace-concurrent-recovery.mjs", "workspace-offline-revocation.mjs",
    "workspace-offline-role.mjs", "workspace-offline.mjs", "workspace-popout.mjs",
  ],
  workspaceOptional: [
    "visual-review-browser.mjs", "workspace-cross-version.mjs", "workspace-rollback.mjs",
  ],
  standalone: ["latex-e2e.mjs", "visual-trial-browser.mjs"],
};

export const browserSkips = {
  "agent-compile-browser.mjs": { full: "Built binary, LaTeXML mirror and OpenSSL for a local mirror" },
  "completion-browser.mjs": { partial: "Typst runtime with its completion export" },
  "desktop-dashboard-browser.mjs": { full: "Built binary" },
  "exports-browser.mjs": { full: "Pinned WASM runtimes" },
  "frame-isolation-browser.mjs": { partial: "Popup protocol support in the selected browser" },
  "harper-browser.mjs": { full: "Pinned Harper runtime" },
  "latex-browser.mjs": { full: "LaTeX mirror" },
  "latex-html-browser.mjs": { full: "LaTeXML engine and mirror, plus OpenSSL for a local mirror" },
  "live-preview-browser.mjs": { full: "Built binary, LaTeXML mirror and OpenSSL for a local mirror" },
  "pdf-viewer-features.mjs": { full: "Built shell and pinned Typst runtime" },
  "pdfcheck-browser.mjs": { full: "Pinned Page runtime" },
  "phone-sync-browser.mjs": { full: "Pinned Markdown runtime" },
  "reader-download-browser.mjs": { full: "Pinned WASM runtimes" },
  "show-in-panes-browser.mjs": { full: "Pinned Markdown runtime" },
  "texyon-browser.mjs": { full: "Built shell" },
  "transport-browser.mjs": { full: "Built binary", partial: "PostgreSQL for deployment cases and Docker with TRANSPORT_TEST_MINIO for MinIO" },
  "typst-viewer.mjs": { full: "Built shell and pinned Typst runtime" },
  "viewer.mjs": { full: "Built shell and LaTeX corpus PDFs" },
};

// The browser job builds the shell and binary, fetches pins, and starts
// PostgreSQL. These remaining optional probes depend on extra inputs or support.
const browserCiOptional = new Set([
  "agent-compile-browser.mjs", "frame-isolation-browser.mjs",
  "latex-browser.mjs", "latex-html-browser.mjs", "live-preview-browser.mjs",
]);

export function inventory(cwd = resolve(import.meta.dirname, "../..")) {
  const files = (pattern) => globSync(pattern, { cwd, exclude: ["**/node_modules"] }).map(path => path.replaceAll("\\", "/")).sort();
  const entries = new Map();
  const errors = [];

  function add(path, suite, commands, ci, expectedSkip, baselineCi = ci) {
    if (entries.has(path)) errors.push(`duplicate classification: ${path}`);
    entries.set(path, { path, suite, commands, ci, baselineCi, ...(expectedSkip && { expectedSkip }) });
  }

  for (const path of files("web/tests/**/*.{js,mjs,cjs,ts,mts,cts,jsx,tsx}")) {
    if (!["browser", "e2e", "fixtures", "helpers", "integration", "unit"].includes(path.split("/")[2])) {
      errors.push(`unrecognized web test root: ${path}`);
    }
  }

  function supported(directory, extensions, helpers = []) {
    const supportedPaths = new Set(files(extensions.split(",").map((extension) => `${directory}/*.${extension}`)));
    for (const entry of globSync(`${directory}/**/*`, { cwd, withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      const path = relative(cwd, resolve(entry.parentPath, entry.name)).replaceAll("\\", "/");
      if (!(directory === "web/tests/unit" && path.startsWith(`${directory}/goldens/`) && path.endsWith(".json")) &&
          !supportedPaths.has(path) && !helpers.includes(path)) {
        errors.push(`unsupported test path: ${path}`);
      }
    }
    return supportedPaths;
  }

  function classify(directory, extensions, groups, describe) {
    const found = supported(directory, extensions);
    for (const [group, names] of Object.entries(groups)) {
      for (const name of names) {
        const path = `${directory}/${name}`;
        if (!found.delete(path) && !entries.has(path)) errors.push(`missing test: ${path}`);
        add(path, ...describe(group, name));
      }
    }
    for (const path of found) errors.push(`unclassified test: ${path}`);
  }

  classify("web/tests/integration", "mjs,js", integration, (group) => group === "local"
    ? ["integration-local", ["make test-web-unit"], "test"]
    : [`integration-${group}`, ["make test-web-unit", "tools/test/suite integration"], "browser", null, null]);
  classify("web/tests/e2e", "mjs", e2e, (group, name) => {
    switch (group) {
      case "suite":
        return ["e2e-suite", [
          "tools/test/suite e2e",
          ...(name === "browser-smoke.mjs" ? ["tools/test/suite smoke"] : []),
        ], "browser", null, null];
      case "workspace":
        return ["workspace", ["tools/test/suite workspace"], "browser", null, null];
      case "workspaceOptional":
        return ["workspace-optional", ["tools/test/suite workspace"], null, {
          full: name === "visual-review-browser.mjs" ? "LaTeXML mirror" : "LIBREPAPER_PREVIOUS_BINARY",
        }];
      default:
        return ["e2e-standalone", [`node web/tests/e2e/${name}`], null];
    }
  });

  for (const path of supported("web/tests/unit", "mjs,js", ["web/tests/unit/helpers/html-tree.mjs"])) {
    add(path, "web-unit", ["make test-web-unit"], "test");
  }
  // The corpus harness needs local documents. Its unit tests also run separately.
  const corpus = "web/tests/browser/corpus";
  const corpusPaths = [
    "README.md", "compare.mjs", "inputs.mjs", "page.mjs", "preview.mjs",
    "server.mjs", "source.mjs", "summary.mjs", "visual.mjs",
  ].map(name => `${corpus}/${name}`);
  for (const path of files([`${corpus}/run.mjs`, `${corpus}/*.test.mjs`])) {
    corpusPaths.push(path);
    if (path.endsWith(".test.mjs")) {
      add(path, "corpus-unit", [`node --experimental-transform-types --test ${path}`], null);
    } else {
      add(path, "corpus-local", [`node --experimental-transform-types ${path} --out /tmp/lp-docs`], null);
    }
  }
  for (const path of supported("web/tests/browser", "mjs", corpusPaths)) {
    const name = path.split("/").at(-1);
    if (name === "viewer.mjs") {
      add(path, "browser", ["tools/test/suite browser", "tools/test/suite browser viewer.mjs"], "test", browserSkips[name], "browser");
    } else {
      add(path, "browser", ["tools/test/suite browser"], "browser", browserSkips[name]);
    }
  }
  for (const path of files(["tools/**/*.test.mjs", "web/tools/*.test.mjs"])) {
    add(path, "tools", ["make test-tools"], "test");
  }
  for (const path of files("web/editors/**/*.{test,check,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}")) {
    if (/^web\/editors\/[^/]+\.test\.mjs$/.test(path)) {
      add(path, "bridge", ["tools/test/suite workspace"], "browser", null, null);
    } else {
      errors.push(`unsupported editor test path: ${path}`);
    }
  }
  for (const path of files("tools/**/*.check.mjs")) {
    if (path === "tools/dev/windows-vm.check.mjs") {
      add(path, "platform", ["tools/test/suite windows-vm"], null);
    } else {
      errors.push(`unclassified tool check: ${path}`);
    }
  }

  const tests = [...entries.values()].sort((a, b) => a.path.localeCompare(b.path, "en"));
  const counts = {};
  for (const { suite } of tests) counts[suite] = (counts[suite] ?? 0) + 1;
  return {
    counts, tests, errors,
    overlaps: tests.filter(({ commands }) => commands.length > 1).map(({ path }) => path),
    ciGaps: tests.filter(({ ci, suite, path }) =>
      !ci || (suite === "browser" && browserCiOptional.has(path.split("/").at(-1)))).map(({ path }) => path),
    baselineCiGaps: tests.filter(({ baselineCi, expectedSkip }) => !baselineCi || expectedSkip).map(({ path }) => path),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const report = inventory();
  switch (process.argv[2]) {
    case "--json":
      console.log(JSON.stringify(report, null, 2));
      break;
    case "integration":
    case "e2e":
    case "workspace": {
      if (report.errors.length) break;
      const pathsFor = (...suites) => report.tests
        .filter(({ suite }) => suites.includes(suite)).map(({ path }) => path);
      let paths;
      switch (process.argv[2]) {
        case "integration":
          paths = pathsFor("integration-deployment", "integration-mixed");
          break;
        case "e2e":
          paths = e2e.suite.map((name) => `web/tests/e2e/${name}`);
          break;
        case "workspace": {
          const scenarios = pathsFor("workspace", "workspace-optional");
          const visualReview = "web/tests/e2e/visual-review-browser.mjs";
          paths = [
            ...pathsFor("bridge"),
            ...scenarios.filter((path) => path !== visualReview),
            ...scenarios.filter((path) => path === visualReview),
          ];
          break;
        }
      }
      console.log(paths.join("\n"));
      break;
    }
    case undefined:
      for (const [suite, count] of Object.entries(report.counts)) console.log(`${suite}: ${count}`);
      for (const { suite, path } of report.tests) console.log(`${suite.padEnd(24)} ${path}`);
      console.log(`Runner overlaps (${report.overlaps.length}):\n${report.overlaps.join("\n")}`);
      console.log(`Current CI coverage gaps (${report.ciGaps.length}):\n${report.ciGaps.join("\n")}`);
      console.log(`Stage 9a baseline CI coverage gaps (${report.baselineCiGaps.length}):\n${report.baselineCiGaps.join("\n")}`);
      break;
    default:
      report.errors.push("usage: node tools/test/inventory.mjs [--json|integration|e2e|workspace]");
  }
  for (const error of report.errors) console.error(error);
  if (report.errors.length) process.exitCode = 1;
}
