import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const tutorial = name => readFileSync(new URL(
  `../../../../docs/examples/tutorial-markdown/${name}`, import.meta.url), "utf8");
const original = tutorial("librepaper.md");
const cases = [];
export default cases;

const label = "Read the rendering guide in this project";
const oldTarget = "sections/rendering.md";
const newTarget = "sections/rendering.md#where-rendering-happens";
const oldKey = "lovelace1843";
const newKey = "hopper1952";
const supportOverrides = {
  "references.bib": tutorial("references.bib") + `
@article{hopper1952,
  author = {Hopper, Grace},
  title = {The Education of a Computer},
  journal = {Proceedings of the ACM National Meeting},
  year = {1952}
}
`,
};

function replaceAt(source, before, after, occurrence = 0) {
  let index = -before.length;
  for (let i = 0; i <= occurrence; i++) {
    index = source.indexOf(before, index + before.length);
    assert.ok(index >= 0, `Missing occurrence ${i + 1} of ${before}`);
  }
  return source.slice(0, index) + after + source.slice(index + before.length);
}

async function checkSequence(locator, read, expected) {
  const deadline = Date.now() + 9000;
  let actual;
  do {
    actual = await read(locator);
    if (JSON.stringify(actual) === JSON.stringify(expected)) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  assert.deepEqual(actual, expected);
}

function add(kind, before, after, { repeat = false, cancel = false } = {}) {
  const occurrence = repeat ? 1 : 0;
  const body = repeat ? replaceAt(original, before, `${before} and ${before}`) : original;
  const expected = cancel ? body : replaceAt(body, before, after, occurrence);
  const id = `md-object-${kind}-${repeat ? "second" : cancel ? "cancel" : "edit"}`;
  cases.push({
    id,
    format: "markdown",
    body,
    expected,
    ...(kind === "citation" && { supportOverrides }),
    async run({ paper, page }) {
      await paper.locator(`.compiler-source-inline[data-markdown-source="${kind}"] .pmv2-link-source`)
        .nth(occurrence).click();
      const dialog = page.getByRole("dialog", { name: "Edit source", exact: true });
      const field = dialog.locator("textarea");
      assert.equal(await field.inputValue(), before, "source overlay selected the wrong range");
      await field.fill(after);
      await dialog.locator(`[data-pmv2-object="${cancel ? "cancel" : "apply"}"]`).click();
      await dialog.waitFor({ state: "hidden" });
    },
    async check({ preview }) {
      if (kind === "link") {
        const targets = repeat ? [oldTarget, newTarget] : [cancel ? oldTarget : newTarget];
        await checkSequence(preview.locator("a").filter({ hasText: label }), links =>
          links.evaluateAll(elements => elements.map(element =>
            element.getAttribute("href")?.match(/sections\/rendering\.md(?:#[^?]*)?$/)?.[0] ?? null)), targets);
      } else {
        const keys = repeat ? [oldKey, newKey] : [cancel ? oldKey : newKey];
        await checkSequence(preview.locator(".citation[data-cites]"), citations =>
          citations.evaluateAll(elements => elements.map(element => element.getAttribute("data-cites"))), keys);
        for (const key of new Set(keys)) {
          await preview.locator(`[id="ref-${key}"]`).waitFor({ state: "visible", timeout: 9000 });
        }
      }
    },
  });
}

for (const options of [{}, { repeat: true }, { cancel: true }]) {
  add("link", `[${label}](${oldTarget})`, `[${label}](${newTarget})`, options);
  add("citation", `[@${oldKey}]`, `[@${newKey}]`, options);
}
