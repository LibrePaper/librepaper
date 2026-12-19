// Where documents of each format render, and with what.
//
// Build selection is deliberately browser-local: the collaborative session
// supplies source files and never this preference, so two people reading the
// same project can compile it with different tools without arguing about it.
// The LaTeX settings beside it are the opposite -- they live in the project's
// shared `meta` map, shared, and are mirrored into state here because that map
// is not itself reactive.
//
// This owns both, the outputs and preview modes that follow from them, and
// the bookkeeping that goes with all of it: which reader's preferences are
// loaded, and which session's LaTeX configuration has been installed. What it
// takes are the two effects it cannot perform -- interrupting whatever is
// being rendered, and asking for a repaint.

import { read as readPreferences } from "../build-preferences.js";
import * as defaultLatex from "../latex.js";

/** @typedef {{ selection: string, backend: string, output?: string, engine?: string, format: string, [key: string]: unknown }} BuildPreference */
/** @typedef {ReturnType<typeof import("../collab.js").join>} BuildSession */

/** @param {{ slug: string, origin: string, read?: typeof readPreferences, latex?: typeof defaultLatex, interrupt?: () => void, paint?: () => void }} options */
export function createBuildSettings({
  slug,
  origin,
  read = readPreferences,
  latex = defaultLatex,
  // A preference or reader change invalidates the current preview.
  interrupt = () => {},
  paint = () => {},
}) {
  const state = $state({
    preferences: { selection: "automatic", backend: "browser", format: "" },
    // What the project says about its LaTeX engine. Redrawn when a change
    // arrives from another collaborator, not only when this browser writes.
    latex: /** @type {ReturnType<typeof engineSettings>} */ ({ engine: "auto", selection: "automatic", backend: "browser", format: "", output: "html" }),
    // What each format is currently producing. These follow from the
    // preference and are kept beside it: they used to live in the page, which
    // meant this module had to hand them back through a callback to set
    // values it had just worked out.
    latexOutput: "html",
    typstOutput: "html",
  });

  // HTML unless the reader's stored default for this format is PDF or they
  // chose PDF from the View menu for this visit. Only the explicit "pdf" reads
  // as one.
  /** @param {BuildPreference} preference */
  const outputOf = (preference) => (preference.output === "pdf" ? "pdf" : "html");

  /// What a preference says about the outputs.
  /** @param {BuildPreference} preference @param {string} format */
  function apply(preference, format) {
    if (format === "latex") state.latexOutput = outputOf(preference);
    if (format === "typst") state.typstOutput = outputOf(preference);
  }

  // Which reader's preferences are loaded, and which session's LaTeX
  // configuration is installed. Neither is state: nothing draws them.
  let previousUser = "";
  let observedSession = null;
  let latexConfigured = false;

  const scope = (user) => ({ origin, user });

  /** @param {BuildPreference} preference @returns {BuildPreference} */
  const engineSettings = (preference) => ({
    ...preference,
    engine: preference.engine || "auto",
    backend: preference.backend || "browser",
    output: preference.output || "html",
  });

  function installLatex(preference) {
    state.latex = engineSettings(preference);
    latex.configure({ project: slug, settings: state.latex });
    latexConfigured = true;
  }

  /** @param {BuildPreference} preference */
  function setLatexPreviewOutput(preference) {
    const output = outputOf(preference);
    state.latex = { ...state.latex, output };
    latex.setPreviewOutput(output);
  }

  /// Load the preferences for the current reader and format.
  /** @param {{ format: string, user: string }} identity */
  function follow({ format, user }) {
    if (previousUser && previousUser !== user) {
      interrupt();
      stopLatex();
    }
    previousUser = user;
    if (!format) return;
    state.preferences = read(scope(user), format);
    if (format === "latex") {
      if (!latexConfigured) installLatex(state.preferences);
      else setLatexPreviewOutput(state.preferences);
    }
    apply(state.preferences, format);
  }

  /// A preference chosen by hand, from the settings dialog or a menu.
  /** @param {BuildPreference} next @param {string} format */
  function choose(next, format) {
    state.preferences = next;
    interrupt();
    apply(next, format);
    if (format === "latex") {
      const settings = engineSettings(next);
      const outputOnly = latexConfigured
        && state.latex.engine === settings.engine
        && state.latex.backend === settings.backend
        && state.latex.tool === next.tool
        && JSON.stringify(state.latex.options) === JSON.stringify(next.options);
      if (outputOnly) {
        setLatexPreviewOutput(next);
      } else {
        installLatex(next);
        latex.setSettings(state.latex);
      }
    }
    paint();
  }

  /// The scope a preference update is written against. Exposed because the
  /// menus build their updates from it before handing them back to `choose`.
  /** @param {string} user */
  function scopeFor(user) {
    return scope(user);
  }

  /// Retire LaTeX work owned by the reader, including exports.
  function stopLatex() {
    latex.cancel();
    observedSession = null;
    latexConfigured = false;
  }

  /// Associate the installed configuration with its session. Moving the
  /// preview away from LaTeX keeps that configuration and its exports alive.
  /** @param {string} format @param {BuildSession | null} session @param {string} user */
  function configureLatex(format, session, user) {
    if (session && observedSession && session !== observedSession) stopLatex();
    if (format !== "latex" || !session) {
      if (latexConfigured) latex.cancelPreview();
      return null;
    }
    if (observedSession === session) return null;
    observedSession = session;
    if (latexConfigured) return null;
    state.preferences = read(scope(user), format);
    apply(state.preferences, format);
    installLatex(state.preferences);
    return state.preferences;
  }

  return { state, follow, choose, scopeFor, stopLatex, configureLatex };
}
