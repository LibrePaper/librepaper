import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const web = fileURLToPath(new URL("../../", import.meta.url));
const coreRoots = [
  "document-session.js",
  "edit-history.js",
  "edit-transactions.js",
  "review-edits.js",
];

const browserRoots = ["browser-edit-history.js", "editor-controller.js", "editor-selection.js"];

// Review new dependencies for browser and bridge compatibility before adding
// them here. Follow approved local modules to catch their new imports too.
const packages = new Set(["loro-crdt"]);
const sharedModules = new Set([
  ...coreRoots,
  "anchors.js",
  "directory-origin.js",
  "line-endings.js",
  "loro-classes.js",
  "loro-cursor.js",
  "loro-review-undo.js",
  "track-changes.js",
  "source-edits.js",
].map((name) => `src/lib/${name}`));

const browserModules = new Set([
  ...sharedModules,
  ...browserRoots.map((name) => `src/lib/${name}`),
]);

function localModule(from, specifier) {
  const path = resolve(dirname(from), specifier.replace(/[?#].*$/, ""));
  return [path, `${path}.js`, `${path}.ts`, join(path, "index.js"), join(path, "index.ts")]
    .find(candidate => statSync(candidate, { throwIfNoEntry: false })?.isFile());
}

function stringValue(expression) {
  if (expression && ts.isStringLiteralLike(expression)) return expression.text;
  if (!expression || !ts.isIdentifier(expression)) return undefined;

  // loro-classes.js binds its Vite-ignored Loro import to a block-local const.
  // Resolve the binding in that block and reject other computed imports.
  let scope = expression.parent;
  while (scope && !ts.isBlock(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
  for (const statement of scope?.statements ?? []) {
    if (statement.pos >= expression.pos) break;
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (ts.isIdentifier(name) && name.text === expression.text && initializer && ts.isStringLiteralLike(initializer)) {
        return initializer.text;
      }
    }
  }
}

function imports(path) {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const dependencies = [];
  function scan(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      dependencies.push(stringValue(node.moduleSpecifier));
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      dependencies.push(stringValue(node.moduleReference.expression));
    } else if (ts.isCallExpression(node) && (
      node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      ts.isIdentifier(node.expression) && node.expression.text === "require"
    )) {
      dependencies.push(stringValue(node.arguments[0]));
    }
    ts.forEachChild(node, scan);
  }
  scan(source);
  return dependencies;
}

function guardImports(roots, allowedModules) {
  const visited = new Set();
  function visit(path, chain) {
    if (visited.has(path)) return;
    visited.add(path);
    for (const specifier of imports(path)) {
      const edge = [...chain, specifier ?? "<computed import>"].join(" → ");
      assert.ok(specifier, `Could not resolve an import statically: ${edge}`);
      if (!/^\.{1,2}\//.test(specifier)) {
        assert.ok(packages.has(specifier), `Forbidden external dependency: ${edge}`);
        continue;
      }

      const target = localModule(path, specifier);
      assert.ok(target, `Could not resolve a local module: ${edge}`);
      const name = relative(web, target).replaceAll("\\", "/");
      assert.ok(allowedModules.has(name), `Unreviewed local dependency: ${edge} (resolves to ${name})`);
      visit(target, [...chain, name]);
    }
  }

  for (const root of roots) {
    const name = `src/lib/${root}`;
    visit(join(web, name), [name]);
  }
}

test("shared editing modules stay independent of editor and runtime adapters", () => {
  guardImports(coreRoots, sharedModules);
});

test("the browser editor controller stays independent of UI and runtime adapters", () => {
  guardImports(browserRoots, browserModules);
});
