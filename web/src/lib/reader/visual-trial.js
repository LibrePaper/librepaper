import { SvelteSet } from "svelte/reactivity";

const SUPPORTED_FORMATS = new Set(["latex", "typst", "markdown", "quarto", "org"]);

/**
 * Session-only Visual mode opt-in used by trial builds. An absent setting
 * leaves the existing Reader preference behavior in place; a supplied blank
 * setting deliberately disables Visual mode for every format.
 */
export function createVisualTrial(setting) {
  const configured = setting !== undefined && setting !== null;
  const allowed = new Set(
    configured
      ? String(setting).split(",").map((format) => format.trim()).filter((format) => SUPPORTED_FORMATS.has(format))
      : [],
  );
  const enabledForSession = new SvelteSet();

  return {
    configured,
    includes(format) {
      return allowed.has(format);
    },
    visualFor(format) {
      if (!configured) return undefined;
      return allowed.has(format) && enabledForSession.has(format);
    },
    setVisual(format, on) {
      if (!configured) return undefined;
      if (!allowed.has(format)) return false;
      if (on) enabledForSession.add(format);
      else enabledForSession.delete(format);
      return true;
    },
  };
}
