import { m } from "../paraglide/messages.js";

// The words on the preview's waiting display. One stage line stands for
// whatever the preview is doing before the first page is on the screen, and
// this is the whole of how that line is chosen.

const ENGINE_NAMES = { typst: "Typst", markdown: "Markdown", quarto: "Markdown", org: "Org" };

/**
 * @param {{ pageDelivered?: boolean, latexPhase?: string, latexScope?: string, engineLoading?: string, compiling?: boolean, step?: { label?: string, kind?: string } | null }} state
 * `latexPhase` and `latexScope` are the LaTeX browser compiler's status and
 * are empty for any other format. `step` is the build's running step; its
 * own label, written by the producer, says better than any of these what the
 * build is doing.
 */
export function waitStageOf({ pageDelivered = false, latexPhase = "", latexScope = "", engineLoading = "", compiling = false, step = null } = {}) {
  // A page the viewer has been handed and has not drawn yet.
  if (pageDelivered) return m.wait_stage_drawing_pages();
  // A browser Typst compile starts its step before the engine is in, so the
  // engine line wins over that one step only.
  if (step?.label && !(engineLoading && step.kind === engineLoading)) return step.label;
  const latexBusy = latexPhase === "loading" || latexPhase === "compiling" || latexPhase === "browser-biber";
  if (latexBusy) {
    if (latexPhase === "browser-biber" || latexScope === "biber") return m.wait_stage_bibliography();
    if (latexScope === "resources") return m.wait_stage_packages();
    if (latexPhase === "loading") return m.wait_stage_latex_engine();
    return m.common_compiling();
  }
  // The renderer for Typst or Markdown is downloaded on first use, and the
  // first render waits for it.
  if (engineLoading) return m.wait_stage_loading_engine({ engine: ENGINE_NAMES[engineLoading] || engineLoading });
  if (compiling) return m.common_compiling();
  return m.wait_stage_preparing();
}
