<script>
  // Which LaTeX engine builds every LaTeX document in this browser. The choice
  // is global: it is read for the format, not for the document open.
  import SettingRow from "./SettingRow.svelte";
  import { defaults, read, update } from "../../lib/build-preferences.js";
  import { m } from "../../lib/paraglide/messages.js";

  let { format = "latex", userId = "anonymous", onpreferences } = $props();

  // The browser compiler ships pdfTeX, XeTeX and LuaTeX, so those are the
  // engines; the first choice is what an untouched preference means.
  const ROW = {
    id: "render-latex-engine", title: m.buildsettings_title(), label: m.common_latex_engine(),
    description: m.buildsettings_description(),
    choices: [
      { value: "automatic", says: m.common_automatic(), patch: { selection: "automatic" } },
      { value: "pdflatex", says: "pdfLaTeX", patch: { selection: "tool", engine: "pdflatex" } },
      { value: "xelatex", says: "XeLaTeX", patch: { selection: "tool", engine: "xelatex" } },
      { value: "texyon", says: m.buildsettings_texyon(), patch: { selection: "tool", engine: "texyon" } },
      { value: "lualatex", says: "LuaLaTeX", patch: { selection: "tool", engine: "lualatex" } },
    ],
    chosen: (preference) => preference.selection === "tool" && ["pdflatex", "xelatex", "lualatex", "texyon"].includes(preference.engine) ? preference.engine : "automatic",
  };

  const scope = () => ({ origin: globalThis.location?.origin || "", user: userId });
  /** @type {import("../../lib/reader/build-settings.svelte.js").BuildPreference} */
  let preference = $state(defaults());
  $effect.pre(() => { preference = read(scope(), format); });

  function choose(value) {
    const choice = ROW.choices.find((each) => each.value === value);
    preference = update(scope(), format, choice.patch);
    onpreferences?.(format, preference);
  }
</script>

<SettingRow id={ROW.id} title={ROW.title} description={ROW.description}>
  <select class="select setting-select" aria-label={ROW.label} value={ROW.chosen(preference)}
          onchange={(event) => choose(event.currentTarget.value)}>
    {#each ROW.choices as choice (choice.value)}<option value={choice.value}>{choice.says}</option>{/each}
  </select>
</SettingRow>

{#if ROW.chosen(preference) === "texyon"}
  <p class="text-sm">{m.buildsettings_texyon_warning()}</p>
{/if}
