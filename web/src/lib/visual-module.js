// Address of a Visual compiler module from the page's module map, or "".
// The map has no imports, so any module can use this without a cycle.
export function visualModule(name) {
  return globalThis.LIBREPAPER_MODULES?.["visual-" + name] ?? "";
}
