import { typstWhole } from "./typst-whole.js";
import { parse } from "./core.js";
import { compileLatex, loadTypst } from "../prosemirror-shared/engines.js";
import { createLatexPaperRenderer } from "../paper/latex-renderer.js";
import {
  latexBlockKey,
  latexFragment,
  latexMarkedDocument,
  latexPreamble,
  splitLatexBlocks,
  splitMarkedHtml,
} from "../paper/latex-blocks.js";

function sameSpan(source, a, b) {
  const left = source.slice(a.from, a.to);
  const right = source.slice(b.from, b.to);
  return a.from + left.search(/\S/) === b.from + right.search(/\S/) && left.trim() === right.trim();
}

export function createPreviews(format, {project = null} = {}) {
  let revision = 0;
  let destroyed = false;
  let typstPromise;
  /** @type {import("../paper/typst-renderer.js").TypstPaperRenderer | null} */
  let ownedTypst = null;
  const getTypst = () => typstPromise ||= loadTypst(project).then(renderer => {
    if (destroyed) renderer.destroy();
    else ownedTypst = renderer;
    return renderer;
  });
  let timer;
  const latex = format === "latex"
    ? createLatexPaperRenderer({ compile: tree => compileLatex(tree, project) })
    : null;

  function targets(source, doc) {
    const found = [];
    let at = doc.attrs?.prefix?.length || 0;
    for (const node of doc.content || []) {
      const raw = node.type === "raw_block" ? node.attrs.value : node.attrs?.raw;
      if (!raw) continue;
      const start = source.indexOf(raw, at);
      if (start < 0) continue;
      at = start + raw.length;
      if (node.type === "raw_block") found.push({ from: start, to: at });
    }
    return found;
  }

  async function render(source, onUpdate, mine, expected) {
    const active = () => !destroyed && mine === revision;
    const parsed = parse(source, format);
    const raw = targets(source, parsed);
    const rendered = new Map();
    const samples = raw.map(target => source.slice(target.from, target.to));
    if (samples.length !== expected.length || samples.some((text, i) => text.trim() !== expected[i].trim())) {
      onUpdate(new Map(expected.map((_, i) => [i, ""])));
      return;
    }
    if (!raw.length) { onUpdate(rendered); return; }
    try {
      if (format === "latex") {
        const blocks = splitLatexBlocks(source);
        const preamble = latexPreamble(source, blocks);
        const whole = latexMarkedDocument(source, blocks);
        const bySpan = new Map();
        const unmatched = [];
        for (const target of raw) {
          const block = blocks.find((candidate) =>
            candidate.render && sameSpan(source, candidate, target)
          );
          if (block) bySpan.set(block, target);
          else unmatched.push(target);
        }
        const fragments = [];
        const keyOf = block => blocks.indexOf(block) + ":" + latexBlockKey(source, block, blocks, preamble);
        for (const [block, target] of bySpan) {
          fragments.push({
            key: keyOf(block),
            source: () => latexFragment(source, block, blocks, preamble),
            target,
          });
        }
        for (const target of unmatched) {
          const text = source.slice(target.from, target.to);
          fragments.push({
            key: `raw:${preamble}:${text}`,
            source: () => `${preamble || "\\documentclass{article}"}\n\\begin{document}\n${text}\n\\end{document}\n`,
            target,
          });
        }

        const files = project?.();
        const tree = { main: files?.main || "main.tex", texts: files?.texts || {}, assets: {} };
        let wholeReturned = false;
        const publish = () => {
          if (!active()) return;
          for (const fragment of fragments) {
            if (!latex.has(fragment.key)) continue;
            const html = latex.render(fragment.key);
            rendered.set(raw.indexOf(fragment.target), html || "");
          }
          onUpdate(new Map(rendered));
          if (wholeReturned) {
            wholeReturned = false;
            const misses = fragments.filter(f => !latex.has(f.key));
            if (misses.length) latex.prepare({tree, fragments: misses, whole: null}, publish);
          }
        };
        // Surface warm-cache hits immediately, while the renderer schedules
        // only misses for compilation.
        publish();
        const markedBlocks = new Set(whole.markers.map(({ block }) => block));
        const markers = whole.markers;
        const wholeJob = markers.length && bySpan.size ? {
          source: whole.source,
          split(html) {
            wholeReturned = true;
            if (!markers.every(({marker}) => html.includes(marker) && html.indexOf(marker) === html.lastIndexOf(marker))) return new Map();
            const sliced = splitMarkedHtml(html, markers);
            const keyed = new Map();
            for (const block of bySpan.keys()) {
              if (!markedBlocks.has(block)) continue;
              const part = sliced.get(block);
              if (part !== undefined) keyed.set(keyOf(block), part);
            }
            return keyed;
          },
        } : null;
        latex.prepare({
          tree,
          fragments,
          whole: wholeJob,
        }, publish);
      } else if (format === "typst") {
        const typstRenderer = await getTypst();
        if (!active()) return;
        const directives = parsed.attrs?.prefix || "";
        const files = project?.() ?? { main: "main.typ", texts: { "main.typ": source }, assets: {} };
        await typstRenderer.prepare(files, directives, () => {});
        if (!active()) return;
        // Prefix definitions and show rules must be present when rendering an
        // unknown invocation. Include earlier raw definitions in source order.
        const entire = typstWhole(typstRenderer, source, raw);
        let prefix = directives;
        raw.forEach((target, index) => {
          const chunk = source.slice(target.from, target.to);
          if (/^\s*#(?:let|set|show|import)\b/.test(chunk)) {
            prefix += chunk + "\n";
            rendered.set(index, "");
            return;
          }
          if (entire.has(index)) {
            rendered.set(index, entire.get(index));
            return;
          }
          const html = typstRenderer.render(prefix + chunk);
          const body = typstRenderer.unframe(html, prefix);
          rendered.set(index, body || "");
        });
        onUpdate(new Map(rendered));
      }
    } catch {
      if (active()) onUpdate(new Map(raw.map((_, i) => [i, ""])));
    }
  }

  return {
    typstRenderer() {
      if (destroyed || format !== "typst") return Promise.resolve(null);
      return getTypst().catch(() => null);
    },
    prepare(source, expected, onUpdate) {
      if (format !== "latex" && format !== "typst") return;
      clearTimeout(timer);
      const mine = ++revision;
      if (destroyed) return;
      if (!expected.length) {
        onUpdate(new Map());
        return;
      }
      timer = setTimeout(() => render(source, onUpdate, mine, expected), 100);
    },
    destroy() {
      clearTimeout(timer);
      destroyed = true;
      revision++;
      latex?.clear();
      // Each preview owns the renderer returned by loadTypst.
      ownedTypst?.destroy();
      ownedTypst = null;
      typstPromise = null;
    },
  };
}
