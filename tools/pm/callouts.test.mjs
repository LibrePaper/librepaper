import assert from "node:assert/strict";
import test from "node:test";
import { calloutNode, parseQuartoCallout, serializeQuartoCallout } from "../../web/src/lib/prosemirror/callouts.js";

const parseInline = text => text ? [{ type: "text", text }] : [];
const parseBody = text => {
  const trimmed = text.trim();
  if (!trimmed) return [];
  return trimmed.split(/\n\s*\n/).map(block => {
    const heading = /^(#{1,6})[ \t]+([^\n]+)$/.exec(block);
    if (heading) return { type: "heading", attrs: { level: heading[1].length, raw: block, format: "quarto" }, content: parseInline(heading[2]) };
    return { type: "paragraph", attrs: { raw: block, format: "quarto" }, content: parseInline(block) };
  });
};
const renderInline = node => node.text || "";
const renderBlock = node => node.type === "heading"
  ? `${"#".repeat(node.attrs.level)} ${node.content.map(renderInline).join("")}`
  : node.content.map(renderInline).join("");
const serialize = node => serializeQuartoCallout(node, { renderInline, renderBlock });

test("parses standalone compact callout fences and keeps option and quote ranges", () => {
  const source = ':::{.callout-note title=\'Data source\' collapse="true"}\nBody text.\n:::\n';
  const parts = parseQuartoCallout(source);
  assert.equal(parts.type, "note");
  assert.equal(parts.title.value, "Data source");
  assert.equal(parts.title.quote, "'");
  const callout = calloutNode(source, parseBody, parseInline);
  assert.equal(callout.attrs.environment, "callout-note");
  assert.equal(callout.attrs.title, "");
  assert.equal(callout.content[0].attrs.command, "quarto-callout-title");
});

test("title and body edits preserve native callout options and fence spelling", () => {
  const source = ':::: {.callout-warning appearance="simple" title="Back up"}\nSave the data first.\n::::\n';
  const callout = calloutNode(source, parseBody, parseInline);
  callout.content[0].content[0].text = "Protect the data";
  callout.content[1].content[0].text = "Create a backup first.";
  assert.equal(serialize(callout), ':::: {.callout-warning appearance="simple" title="Protect the data"}\nCreate a backup first.\n::::\n');
});

test("body deletion does not restore the original prose", () => {
  const source = '::: {.callout-tip title="Shortcut"}\nRemove this sentence.\n:::\n';
  const callout = calloutNode(source, parseBody, parseInline);
  callout.content = [callout.content[0]];
  assert.equal(serialize(callout), '::: {.callout-tip title="Shortcut"}\n\n:::\n');
});

test("a callout body heading is an editable native title while body remains separate", () => {
  const source = "::: {.callout-note}\n\n## Reproducing the figure\n\nRun the script from the project root.\n\n:::\n";
  const callout = calloutNode(source, parseBody, parseInline);
  assert.equal(callout.content[0].attrs.command, "quarto-callout-title");
  assert.equal(callout.content.length, 2);
  callout.content[0].content[0].text = "Recreate the plot";
  callout.content[1].content[0].text = "Run the script from the project folder.";
  assert.equal(serialize(callout), "::: {.callout-note}\n\n## Recreate the plot\n\nRun the script from the project folder.\n\n:::\n");
});

test("balanced nested callouts keep their own closing fences and malformed divs stay unsupported", () => {
  assert.equal(parseQuartoCallout("::: {.callout-note}\n::: {.callout-tip}\ntext\n:::\n:::\n").type, "note");
  assert.equal(parseQuartoCallout("::: {.callout-note}\n::: {.callout-tip}\ntext\n:::\n"), null);
  assert.equal(parseQuartoCallout("::: {.callout-note}\nmissing close\n"), null);
  assert.equal(parseQuartoCallout("::: {.content-visible}\ntext\n:::\n"), null);
});
