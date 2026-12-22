import { Plugin } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { harperAvailable, lintProse } from "../harper/client.js";
import { flushPendingSelection } from "../prosemirror-shared/review.js";


const DELAY = 450;
const MAX_TEXT = 2_000_000;
const MAX_CACHE = 3000;
const resultMeta = Symbol("visual-proofing-result");

/** Harper underlines for compiler Visual, restricted to verified source ranges. */
export function visualProofing({ dialect, enabled = true, mapRange, lint = lintProse, delay = DELAY }) {
  if (!enabled || !harperAvailable()) return null;
  let plugin;
  plugin = new Plugin({
    state: {
      init: () => DecorationSet.empty,
      apply(transaction, decorations) {
        let next = transaction.docChanged ? decorations.map(transaction.mapping, transaction.doc) : decorations;
        const result = transaction.getMeta(plugin);
        if (result?.[resultMeta]) next = DecorationSet.create(transaction.doc, result.ranges);
        return next;
      },
    },
    props: { decorations: state => plugin.getState(state) },
    view(view) {
      let timer = null, running = false, again = false, destroyed = false, generation = 0;
      const cache = new Map();
      const schedule = (wait = delay) => { clearTimeout(timer); timer = setTimeout(pass, wait); };
      const blocks = () => {
        const found = [];
        let total = 0;
        view.state.doc.descendants((node, pos) => {
          if (!node.isTextblock) return;
          const text = node.textBetween(0, node.content.size, "\n", "\n");
          if (!text || total + text.length > MAX_TEXT) return;
          total += text.length;
          found.push({ from: pos + 1, text });
          return false;
        });
        return found;
      };
      const save = (key, lints) => {
        cache.delete(key); cache.set(key, lints);
        while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
      };
      async function pass() {
        timer = null;
        if (destroyed || running) { again = true; return; }
        const started = ++generation, state = view.state, entries = blocks();
        if (!entries.length) return;
        running = true;
        try {
          // Rendered prose is already plain text. Keep one request in flight
          // so editing a long document cannot queue thousands of stale jobs.
          const current = () => !destroyed && started === generation && view.state.doc === state.doc;
          const results = new Map();
          for (const { text } of entries) {
            if (results.has(text)) continue;
            const issues = cache.get(text) ?? await lint(text, dialect);
            if (!current()) return;
            results.set(text, issues);
            if (!cache.has(text) && text.length <= 4096) save(text, issues);
          }
          const ranges = [];
          for (const { from, text } of entries) for (const lint of results.get(text) || []) {
            const a = from + lint.from, b = from + lint.to;
            if (b <= a || a < from || b > from + text.length || !mapRange(a, b)) continue;
            ranges.push(Decoration.inline(a, b, { title: lint.message, class: lint.kind === "Spelling" || lint.kind === "Typo"
              ? "compiler-visual-proofing-spelling" : "compiler-visual-proofing-grammar" }));
          }
          flushPendingSelection(view);
          if (!current()) return;
          view.dispatch(view.state.tr.setMeta(plugin, { [resultMeta]: true, ranges }));
        } catch { /* proofing is advisory and must not affect editing */ }
        finally { running = false; if (again && !destroyed) { again = false; schedule(0); } }
      }
      schedule();
      return {
        update(current, previous) { if (current.state.doc !== previous.doc) { generation++; schedule(); } },
        destroy() { destroyed = true; generation++; clearTimeout(timer); cache.clear(); },
      };
    },
  });
  return plugin;
}
