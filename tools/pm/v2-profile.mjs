// Benchmark-only instrumentation; enabled by v2-bench.mjs --profile.
import { createRequire } from "node:module";
const require = createRequire(new URL("../../web/package.json", import.meta.url));
export const phases = ["parse", "projection", "state", "dom"];

export function timingPlugin() {
  const ts = require("typescript");
  return {
    name: "v2-benchmark-phase-timing", enforce: "pre",
    transform(code, id) {
      if (!id.replaceAll("\\", "/").includes("/web/src/lib/prosemirror-v2/") || !id.endsWith(".js")) return null;
      const source = ts.createSourceFile(id, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
      let changed = false;
      const result = ts.transform(source, [context => {
        const visit = node => {
          const original = node;
          node = ts.visitEachChild(node, visit, context);
          if (!ts.isCallExpression(original)) return node;
          const name = original.expression.getText(source);
          const phase = name === "parseDocument" ? "parse" : name === "projection" ? "projection"
            : ["EditorState.create", "view.state.apply", "view.state.reconfigure"].includes(name) ? "state"
              : name === "view.updateState" ? "dom" : null;
          if (!phase) return node;
          changed = true;
          return ts.factory.createCallExpression(ts.factory.createPropertyAccessExpression(
            ts.factory.createPropertyAccessExpression(ts.factory.createIdentifier("globalThis"), "__v2Timing"), "measure"), undefined,
          [ts.factory.createStringLiteral(phase), ts.factory.createArrowFunction(undefined, undefined, [], undefined,
            ts.factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken), node)]);
        };
        return node => ts.visitNode(node, visit);
      }]);
      try { return changed ? { code: ts.createPrinter().printFile(result.transformed[0]), map: null } : null; }
      finally { result.dispose(); }
    },
  };
}

// Inclusive synchronous intervals become exclusive phase totals by subtracting
// nested measured work. Uninstrumented host work/layout/paint stays in latency.
export function installTiming() {
  let current = null;
  const stack = [];
  window.__v2Timing = {
    last: null,
    begin() { current = { parse: 0, projection: 0, state: 0, dom: 0 }; },
    end() { this.last = current; current = null; },
    measure(phase, run) {
      if (!current) return run();
      const sample = current, frame = { start: performance.now(), nested: 0 };
      stack.push(frame);
      try { return run(); }
      finally {
        const duration = performance.now() - frame.start;
        stack.pop();
        sample[phase] += Math.max(0, duration - frame.nested);
        if (stack.length) stack[stack.length - 1].nested += duration;
      }
    },
  };
}
export const phaseStats = (samples, stats) => Object.fromEntries(phases.map(phase => [phase, stats(samples.map(sample => sample[phase]))]));
