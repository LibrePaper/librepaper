// Diagnostic batch totals, not per-key timing or exclusive CPU attribution.
const names = ["LayoutDuration", "RecalcStyleDuration", "ScriptDuration", "TaskDuration"];
export async function createCostProbe(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const begin = async () => new Map((await cdp.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]));
  return { begin, close: () => cdp.detach(), async end(before, samples) {
    const after = await begin(), milliseconds = {};
    for (const name of names) {
      const delta = after.get(name) - before.get(name);
      if (!Number.isFinite(delta) || delta < 0) throw new Error(`Invalid CDP cost metric ${name}`);
      milliseconds[name] = Math.round(delta * 1000000) / 1000;
    }
    return { samples, milliseconds };
  } };
}
