import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

// Node has no stylesheet loader; keep the real rendering implementation and
// installed KaTeX, omitting only the browser's static stylesheet imports.
const styles = registerHooks({ load(url, context, nextLoad) {
  return new URL(url).pathname.endsWith(".css")
    ? { format: "module", source: url.endsWith("?inline") ? 'export default "";' : "", shortCircuit: true } : nextLoad(url, context);
} });
const { renderObject, mathObject } = await import("../../web/tests/fixtures/legacy-visual/render.js");
test.after(() => styles.deregister());

function element() {
  const classes = new Set(), attributes = new Map();
  return {
    textContent: "", innerHTML: "",
    classList: { add: name => classes.add(name), remove: (...names) => names.forEach(name => classes.delete(name)),
      contains: name => classes.has(name), toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); } },
    setAttribute: (name, value) => attributes.set(name, value), removeAttribute: name => attributes.delete(name),
    getAttribute: name => attributes.get(name),
  };
}
for (const format of ["latex", "markdown", "quarto"]) {
  test(`${format}: actual KaTeX preserves native input and exposes mathematical output`, () => {
    const dom = element(), source = String.raw`$\frac{x}{2}$`, object = { source, format, inline: true };
    const cleanup = renderObject(dom, object);
    assert.equal(object.source, source);
    assert.equal(dom.innerHTML.includes('class="katex"'), true);
    assert.equal(dom.innerHTML.includes("<math"), true);
    assert.equal(dom.getAttribute("aria-description"), String.raw`\frac{x}{2}`);
    cleanup();
  });
}
test("bounded math recognition declines adjacent formulas and nonmath native objects", () => {
  for (const source of ["plain", "$a$ $b$", "`$a$`", "$$a$$"]) {
    assert.equal(mathObject({ source, format: "markdown", inline: true }), null);
  }
  assert.equal(mathObject({ source: String.raw`\[x^2\]`, format: "latex", inline: false }).expression, "x^2");
  assert.equal(mathObject({ source: String.raw`\begin{equation}x\label{kept}\end{equation}`, format: "latex", inline: false }).expression, "x");
});
test("unrecognized and unsupported TeX retain exact native text", () => {
  for (const source of ["\\unknown{body}", "$\\unknown{body}$"]) {
    const dom = element();
    renderObject(dom, { source, format: "latex", inline: true });
    assert.equal(dom.textContent, source);
    assert.equal(dom.classList.contains("pmv2-rendered-math"), false);
  }
});
test("Typst is native-only and unavailable compilers leave exact source", async () => {
  const dom = element(), object = { source: "$frac(x, 2)$", format: "typst", inline: true };
  renderObject(dom, object);
  assert.equal(dom.textContent, object.source);
  let received;
  renderObject(dom, object, { renderTypst(source, options) { received = { source, inline: options.inline }; return null; } });
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(received, { source: object.source, inline: true });
  assert.equal(dom.textContent, object.source);
});
test("cleanup aborts native work and prevents stale completion replacing newer content", async () => {
  const dom = element();
  let resolve, signal;
  const cleanup = renderObject(dom, { source: "$old$", format: "typst", inline: true }, {
    renderTypst(_source, options) { signal = options.signal; return new Promise(done => { resolve = done; }); },
  });
  await Promise.resolve();
  cleanup();
  assert.equal(signal.aborted, true);
  renderObject(dom, { source: "new exact source", format: "markdown", inline: true });
  resolve("<math><mi>old</mi></math>");
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.equal(dom.textContent, "new exact source");
});

test("refresh retains previous math until native work resolves", async () => {
  const dom = element();
  renderObject(dom, { source: "$x$", format: "latex", inline: true });
  const previous = dom.innerHTML;
  const cleanup = renderObject(dom, { source: "$y$", format: "typst", inline: true }, {
    renderTypst() { return new Promise(() => {}); },
  });
  await Promise.resolve();
  assert.equal(dom.innerHTML, previous);
  cleanup();
});

test("only one inline LaTeX line separator is drawn as a break", () => {
  const broken = object => { const dom = element(); renderObject(dom, object); return dom.classList.contains("pmv2-break"); };
  for (const source of ["\\\\", "\\\\*", "\\\\[2pt] ", "\\\\ *\n[2pt]"]) {
    assert.equal(broken({ source, format: "latex", inline: true }), true, source);
    assert.equal(broken({ source, format: "latex", inline: false }), false, `block ${source}`);
    for (const format of ["typst", "markdown", "quarto"]) assert.equal(broken({ source, format, inline: true }), false, `${format} ${source}`);
  }
  for (const source of ["\\\\(SE)", "\\\\[2pt](SE)", "\\\\\\\\", "\\\\[", "\\", "$x$", "\\(x\\)", "\\[x\\]", "\\ref{a}", "\\makecell{A\\\\B}"])
    assert.equal(broken({ source, format: "latex", inline: true }), false, source);
});
test("the break goes away when its element shows another object", () => {
  for (const next of ["\\ref{a}", "$x$", "$\\unknown{body}$"]) {
    const dom = element();
    renderObject(dom, { source: "\\\\", format: "latex", inline: true });
    assert.equal(dom.classList.contains("pmv2-break"), true);
    assert.equal(dom.textContent, "\\\\");
    renderObject(dom, { source: next, format: "latex", inline: true });
    assert.equal(dom.classList.contains("pmv2-break"), false, next);
    renderObject(dom, { source: "\\\\*", format: "latex", inline: true });
    assert.equal(dom.classList.contains("pmv2-break"), true, `back from ${next}`);
  }
});

for (const format of ["markdown", "quarto"]) {
  for (const newline of ["\n", "\r\n"]) test(`${format}: display math description keeps TeX comments silent (${newline.length})`, () => {
    for (const [body, expected] of [
      ["z + % Secret purple elephants" + newline + "9", "z + 9"],
      [String.raw`50\% + % Secret purple elephants` + newline + "9", String.raw`50\% + 9`],
      [String.raw`x \\% Secret purple elephants` + newline + "+ 9", String.raw`x \\+ 9`],
    ]) {
      const source = "$$" + newline + body + newline + "$$", object = { source, format, inline: false }, dom = element();
      const cleanup = renderObject(dom, object);
      assert.equal(dom.classList.contains("pmv2-rendered-math"), true);
      assert.equal(dom.getAttribute("aria-description"), expected);
      assert.equal(dom.getAttribute("aria-description").includes("Secret"), false);
      assert.equal(object.source, source);
      assert.equal(mathObject(object).native, source);
      cleanup();
    }
  });
}
