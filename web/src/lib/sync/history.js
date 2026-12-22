/** @param {() => string} key @param {Pick<Storage, "getItem" | "setItem">} [storage] */
export function createSyncHistory(key, storage) {
  function list() {
    try {
      const value = (storage ?? globalThis.localStorage).getItem(key());
      const entries = JSON.parse(value ?? "[]");
      return Array.isArray(entries) ? entries : [];
    } catch {
      return [];
    }
  }

  function record(plan, target) {
    const pull = plan.direction === "toProject";
    const entry = {
      at: new Date().toISOString(),
      action: pull ? "to-project" : "to-repository",
      ok: true,
      summary: { files: plan.rows.length },
      detail: pull ? plan.message : target,
    };
    try {
      (storage ?? globalThis.localStorage).setItem(key(), JSON.stringify([entry, ...list()].slice(0, 20)));
    } catch { /* history is optional */ }
  }

  return { list, record };
}
