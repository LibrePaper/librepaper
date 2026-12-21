import assert from "node:assert/strict";

const fields = ["version", "id", "format", "body", "expected", "steps"];
const formats = new Set(["markdown", "quarto", "latex", "html", "typst"]);
const styles = new Set(["paragraph", "h1", "h2", "h3", "h4", "h5", "h6"]);
const editingKey = /^(?:(?:Shift\+)?(?:Arrow(?:Left|Right|Up|Down)|Home|End|PageUp|PageDown|Backspace|Delete|Enter|Tab)|(?:Control|Meta)\+(?:Shift\+)?[ABIUYZabiuyz])$/;
const maxWait = 5000;

const text = value => typeof value === "string";
const index = value => Number.isSafeInteger(value) && value >= 0;

function validStep(step) {
  if (!Array.isArray(step)) return false;
  const [action, first, second, third, fourth] = step;
  switch (action) {
    case "select":
      // Offsets are UTF-16 code units, in anchor/head order.
      return step.length === 5 && text(first) && first.length > 0 &&
        index(second) && second <= first.length && index(third) && third <= first.length &&
        index(fourth);
    case "type":
      return step.length === 2 && text(first) && first.length > 0;
    case "key":
      return step.length === 2 && text(first) && first.trim() === first && editingKey.test(first);
    case "button":
      // The runner resolves this through an exact accessible-name lookup.
      return step.length === 2 && text(first) && first.length > 0 && first.length <= 120 &&
        first.trim() === first && !/[\u0000-\u001f\u007f]/.test(first);
    case "heading":
      return step.length === 2 && styles.has(first);
    case "overlay":
      return step.length === 4 && index(first) && text(second) &&
        (third === null || text(third));
    case "paragraph":
      return step.length === 3 && text(first) && first.length > 0 && typeof second === "boolean";
    case "wait":
      return step.length === 2 && index(first) && first <= maxWait;
    default:
      return false;
  }
}

function validateSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw Error("Recording must contain a nonempty steps array");
  }
  for (let i = 0; i < steps.length; i++) {
    if (!validStep(steps[i])) throw Error(`Recording step ${i + 1} is invalid`);
  }
}

export function validateId(id) {
  if (!text(id) || id.trim() !== id || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) {
    throw Error("Recording id must be lower-kebab");
  }
}

export function validateRecording(recording) {
  if (recording === null || typeof recording !== "object" || Array.isArray(recording) ||
      Object.keys(recording).length !== fields.length ||
      !fields.every(field => Object.hasOwn(recording, field))) {
    throw Error("Recording must contain only version, id, format, body, expected and steps");
  }
  const { version, id, format, body, expected, steps } = recording;
  if (version !== 1) throw Error("Recording version must be 1");
  validateId(id);
  if (!formats.has(format)) throw Error("Recording format is invalid");
  if (!text(body) || !text(expected)) throw Error("Recording body and expected must be strings");
  validateSteps(steps);
  return recording;
}

async function overlay({ paper, page }, position, before, after) {
  await paper.locator(".pmv2-link-source, .pmv2-figure-source").nth(position).click();
  const dialog = page.locator("dialog.pmv2-source-overlay[open]");
  const field = dialog.locator("textarea");
  assert.equal(await field.inputValue(), before.replace(/\r\n?/g, "\n"),
    "Source overlay selected the wrong range");
  if (after !== null) await field.fill(after);
  const action = after === null ? "cancel" : "apply";
  await dialog.locator(`[data-pmv2-object="${action}"]`).click();
  await dialog.waitFor({ state: "hidden" });
}

async function paragraph({ paper }, content, present) {
  const literal = content.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await paper.locator("p").filter({ hasText: new RegExp("^" + literal + "(?![\\s\\S])") })
    .waitFor({ state: present ? "visible" : "detached" });
}

export async function replay(env, steps) {
  validateSteps(steps);
  for (const [i, [action, ...args]] of steps.entries()) {
    try {
      if (action === "overlay") await overlay(env, ...args);
      else if (action === "paragraph") await paragraph(env, ...args);
      else await env[action](...args);
    } catch (cause) {
      throw Error(`Recording step ${i + 1} (${action}) failed: ${cause?.message ?? cause}`, { cause });
    }
  }
}
