import assert from "node:assert/strict";
import { inlineKind, inlineSpecs } from "../../src/lib/paper/inline.js";

const none = () => false;

// A strong span hides both markers and marks the text between them.
{
  const text = "**bold**";
  const tokens = [{ kind: "command", name: "strong", from: 0, to: 8, body: { from: 2, to: 6 } }];
  const specs = inlineSpecs(tokens, "markdown", { from: 0, to: 8 }, { revealed: none, annotated: none, text });
  assert.deepEqual(specs, [
    { type: "hide", from: 0, to: 2 },
    { type: "hide", from: 6, to: 8 },
    { type: "mark", from: 2, to: 6, kind: "strong" },
  ]);
}

// A token the caret touches shows its markers: nothing is drawn for it.
{
  const text = "**bold**";
  const tokens = [{ kind: "command", name: "strong", from: 0, to: 8, body: { from: 2, to: 6 } }];
  const specs = inlineSpecs(tokens, "markdown", { from: 0, to: 8 }, { revealed: () => true, annotated: none, text });
  assert.deepEqual(specs, []);
}

// A token a comment or tracked change sits on is left as source.
{
  const text = "**bold**";
  const tokens = [{ kind: "command", name: "strong", from: 0, to: 8, body: { from: 2, to: 6 } }];
  const specs = inlineSpecs(tokens, "markdown", { from: 0, to: 8 }, { revealed: none, annotated: () => true, text });
  assert.deepEqual(specs, []);
}

// Emphasis around strong: each token is styled, with its own markers hidden.
{
  const text = "*a **b** c*";
  const tokens = [
    {
      kind: "command",
      name: "emph",
      from: 0,
      to: 11,
      body: { from: 1, to: 10 },
      children: [
        { kind: "text", from: 1, to: 3 },
        { kind: "command", name: "strong", from: 3, to: 8, body: { from: 5, to: 6 } },
        { kind: "text", from: 8, to: 10 },
      ],
    },
  ];
  const specs = inlineSpecs(tokens, "markdown", { from: 0, to: 11 }, { revealed: none, annotated: none, text });
  const marks = specs.filter((spec) => spec.type === "mark");
  assert.equal(marks.length, 2);
  assert.deepEqual(marks, [
    { type: "mark", from: 1, to: 10, kind: "emph" },
    { type: "mark", from: 5, to: 6, kind: "strong" },
  ]);
  assert.equal(specs.filter((spec) => spec.type === "hide").length, 4);
}

// A link whose hidden tail spans a newline stays source.
{
  const text = "[t](u\nv)";
  const tokens = [{ kind: "command", name: "href", from: 0, to: 9, body: { from: 1, to: 2 }, args: [] }];
  const specs = inlineSpecs(tokens, "markdown", { from: 0, to: 9 }, { revealed: none, annotated: none, text });
  assert.deepEqual(specs, []);
}

// A token that lies outside the paragraph is ignored.
{
  const text = "**a** and **bold**";
  const tokens = [
    { kind: "command", name: "strong", from: 0, to: 5, body: { from: 2, to: 3 } },
    { kind: "command", name: "strong", from: 10, to: 18, body: { from: 12, to: 16 } },
  ];
  const specs = inlineSpecs(tokens, "markdown", { from: 0, to: 5 }, { revealed: none, annotated: none, text });
  assert.deepEqual(specs.filter((spec) => spec.type === "mark"), [{ type: "mark", from: 2, to: 3, kind: "strong" }]);
}

// An unknown token name is ignored, even with a body.
{
  const text = "**bold**";
  const tokens = [{ kind: "command", name: "frobnicate", from: 0, to: 8, body: { from: 2, to: 6 } }];
  const specs = inlineSpecs(tokens, "markdown", { from: 0, to: 8 }, { revealed: none, annotated: none, text });
  assert.deepEqual(specs, []);
}

// With an offset, the tokens are in slice coordinates and the emitted ranges are shifted to document offsets.
{
  const slice = "**bold**";
  const tokens = [{ kind: "command", name: "strong", from: 0, to: 8, body: { from: 2, to: 6 } }];
  const specs = inlineSpecs(tokens, "markdown", { from: 0, to: 8 }, { revealed: none, annotated: none, text: slice, offset: 10 });
  assert.deepEqual(specs, [
    { type: "hide", from: 10, to: 12 },
    { type: "hide", from: 16, to: 18 },
    { type: "mark", from: 12, to: 16, kind: "strong" },
  ]);
}

// Inline math becomes one widget spec over its whole token, shifted by the offset; the token stays in slice coordinates.
{
  const slice = "The $x^2$ here.";
  const token = { kind: "math", from: 4, to: 10, display: false, body: { from: 5, to: 9 }, meta: { open: "$", close: "$" } };
  const specs = inlineSpecs([token], "markdown", { from: 0, to: slice.length }, { revealed: none, annotated: none, text: slice, offset: 20 });
  assert.deepEqual(specs, [{ type: "widget", widget: "math", from: 24, to: 30, token }]);
}

// Display math is drawn as a block by its own renderer, so it gets no inline widget.
{
  const text = "$$x^2$$";
  const tokens = [{ kind: "math", from: 0, to: 7, display: true, body: { from: 2, to: 5 } }];
  const specs = inlineSpecs(tokens, "markdown", { from: 0, to: 7 }, { revealed: none, annotated: none, text });
  assert.deepEqual(specs, []);
}

// Revealed inline math keeps its source: the caret inside it shows the TeX.
{
  const text = "$x^2$";
  const tokens = [{ kind: "math", from: 0, to: 5, display: false, body: { from: 1, to: 4 } }];
  const specs = inlineSpecs(tokens, "markdown", { from: 0, to: 5 }, { revealed: () => true, annotated: none, text });
  assert.deepEqual(specs, []);
}

// Each language names its inline kinds in its own way.
{
  assert.equal(inlineKind("markdown", { kind: "command", name: "strike" }), "strike");
  assert.equal(inlineKind("markdown", { kind: "command", name: "sub" }), "sub");
  assert.equal(inlineKind("markdown", { kind: "command", name: "href" }), "link");
  assert.equal(inlineKind("markdown", { kind: "command", name: "mark" }), null);
  assert.equal(inlineKind("org", { kind: "command", name: "span", meta: { classes: "underline" } }), "underline");
  assert.equal(inlineKind("org", { kind: "command", name: "span" }), null);
  assert.equal(inlineKind("org", { kind: "command", name: "emph" }), "emph");
  assert.equal(inlineKind("typst", { kind: "command", name: "strong" }), "strong");
  assert.equal(inlineKind("typst", { kind: "raw", name: "inline" }), "code");
  assert.equal(inlineKind("typst", { kind: "command", name: "inline" }), null);
  assert.equal(inlineKind("typst", { kind: "command", name: "link", meta: { raw: "true" } }), null);
  assert.equal(inlineKind("typst", { kind: "command", name: "link", meta: {} }), "link");
  assert.equal(inlineKind("latex", { kind: "command", name: "strong" }), null);
}

// LaTeX commands carry their arguments in `args`; the visible one is marked.
{
  const text = "\\textbf{x}";
  const tokens = [{ kind: "command", name: "textbf", from: 0, to: 10, body: { from: 8, to: 9 }, args: [{ from: 8, to: 9 }] }];
  const specs = inlineSpecs(tokens, "latex", { from: 0, to: 10 }, { revealed: none, annotated: none, text });
  assert.deepEqual(specs, [
    { type: "hide", from: 0, to: 8 },
    { type: "hide", from: 9, to: 10 },
    { type: "mark", from: 8, to: 9, kind: "strong" },
  ]);
}
{
  const text = "\\href{u}{t}";
  const tokens = [{ kind: "command", name: "href", from: 0, to: 12, body: { from: 10, to: 11 }, args: [{ from: 6, to: 7 }, { from: 10, to: 11 }] }];
  const specs = inlineSpecs(tokens, "latex", { from: 0, to: 12 }, { revealed: none, annotated: none, text });
  assert.deepEqual(specs, [
    { type: "hide", from: 0, to: 10 },
    { type: "hide", from: 11, to: 12 },
    { type: "mark", from: 10, to: 11, kind: "link" },
  ]);
}
