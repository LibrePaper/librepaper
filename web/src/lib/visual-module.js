// Address of a Visual compiler module from the page's module map, or "".
export function visualModule(name) {
  return globalThis.LIBREPAPER_MODULES?.["visual-" + name] ?? "";
}
