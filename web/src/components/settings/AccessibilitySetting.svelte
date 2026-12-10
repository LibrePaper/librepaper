<script>
  // PDF accessibility check, for this person in this browser: each PDF preview
  // is checked against PDF/UA-1 and its failures are listed.
  import SettingRow from "./SettingRow.svelte";
  import { readAccessibilityCheck, writeAccessibilityCheck } from "../../lib/build-preferences.js";
  import { m } from "../../lib/paraglide/messages.js";

  let { userId = "anonymous" } = $props();

  const scope = () => ({ origin: globalThis.location?.origin || "", user: userId });
  let value = $state(false);
  $effect.pre(() => { value = readAccessibilityCheck(scope()); });

  function choose(next) {
    value = writeAccessibilityCheck(scope(), next);
  }
</script>

<SettingRow id="render-accessibility-check" title={m.accessibilitysetting_title()} description={m.accessibilitysetting_description()}>
  <input type="checkbox" class="checkbox" aria-label={m.accessibilitysetting_title()} checked={value}
         onchange={(event) => choose(event.currentTarget.checked)} />
</SettingRow>
