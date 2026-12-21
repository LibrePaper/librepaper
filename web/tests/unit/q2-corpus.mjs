import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { corpusProjects } from "../../tools/q2/corpus-projects.mjs";

test("corpusProjects loads a top-level local citation style under sibling rules", async t => {
  const root = await mkdtemp(join(tmpdir(), "q2-corpus-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const styles = {
    local: "csl: 'local.csl'",
    remote: "csl: https://example.com/remote.csl",
    traversal: "csl: ../outside.csl",
    symlink: "csl: linked.csl",
    nested: "format:\n  html:\n    csl: local.csl",
    list: "csl:\n  - local.csl",
  };
  await writeFile(join(root, "local.csl"), "<style/>");
  await symlink("local.csl", join(root, "linked.csl"));
  for (const [name, frontMatter] of Object.entries(styles)) {
    await writeFile(join(root, name + ".qmd"), "---\n" + frontMatter + "\n---\n\nBody\n");
  }

  const byMain = new Map();
  for await (const project of corpusProjects(root)) byMain.set(project.main, project);
  assert.equal(byMain.size, Object.keys(styles).length);
  const local = byMain.get("local.qmd");
  assert.equal(local.texts["local.csl"], "<style/>");
  assert.deepEqual(local.corpus, { loaded: 1, skipped: 0 });
  for (const name of ["remote", "traversal", "symlink", "nested", "list"]) {
    const project = byMain.get(name + ".qmd");
    assert.deepEqual(Object.keys(project.texts), [project.main]);
    assert.deepEqual(project.corpus, { loaded: 0, skipped: Number(name === "symlink") });
  }
});
