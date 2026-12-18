<script>
  // What the Quarto preview shows, for this person in this browser: the live
  // draft, or the output of the last Run code. Run code needs the desktop app
  // and a server that allows building on this computer, so elsewhere the
  // setting is off and shows the draft.
  import SettingRow from "./SettingRow.svelte";
  import { readQuartoPreviewSource, writeQuartoPreviewSource } from "../../lib/build-preferences.js";
  import { desktop, INSTALL_URL } from "../../lib/desktop/client.js";
  import { localBuildsAllowed } from "../../lib/host-switches.js";
  import { m } from "../../lib/paraglide/messages.js";

  let { userId = "anonymous", onchange = undefined } = $props();

  const available = Boolean(desktop());
  const runnable = $derived(available && localBuildsAllowed());
  const scope = () => ({ origin: globalThis.location?.origin || "", user: userId });
  let value = $state("draft");
  $effect.pre(() => { value = readQuartoPreviewSource(scope()); });

  function choose(next) {
    value = writeQuartoPreviewSource(scope(), next);
    onchange?.(value);
  }
</script>

{#snippet desktopNote()}
  <span>{m.quartopreviewsourcesetting_desktop_note()}</span>
  <a href={INSTALL_URL} target="_blank" rel="noreferrer">{m.common_get_desktop_app()}</a>
{/snippet}

<SettingRow id="render-quarto-source" title={m.quartopreviewsourcesetting_title()}
            description={m.quartopreviewsourcesetting_description()} note={available ? undefined : desktopNote}>
  <select class="select setting-select" aria-label={m.quartopreviewsourcesetting_aria()}
          value={runnable ? value : "draft"} disabled={!runnable}
          onchange={(event) => choose(event.currentTarget.value)}>
    <option value="draft">{m.quartopreviewsourcesetting_draft()}</option>
    <option value="run">{m.quartopreviewsourcesetting_run()}</option>
  </select>
</SettingRow>
