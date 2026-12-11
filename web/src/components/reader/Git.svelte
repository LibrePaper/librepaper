<script>
  // The Git panel. Every project that can be edited has one.
  //
  // A web project cannot run git, so its panel shows the last push and, in the
  // desktop app, connects the project to a git repository kept on this computer
  // (git/GitWeb.svelte), which wears the tab strip. The state belongs to a controller in lib/reader; this
  // lays the panel out.
  import GitWeb from "./git/GitWeb.svelte";
  import { m } from "../../lib/paraglide/messages.js";

  let {
    open = false,
    // The controller, the project and what the reader may do.
    web = null,
    slug = "",
    linkKey = "",
    // The desktop app connects a repository: its connection.
    desktop = false,
    connection = null,
    // Opens the history panel.
    onhistory = null,
    // Opens a conflicted file in the main area: `(path) => void`.
    onconflict = null,
    // Opens a file's changes from the Incoming or Outgoing list in the main
    // area: `(path, side) => void`.
    onfile = null,
  } = $props();
</script>

<section class="panel panel-tabbed git-panel" aria-label={m.panels_git()}>
  <GitWeb {web} {slug} {linkKey} {open} {desktop} {connection} {onhistory} {onconflict} {onfile} />
</section>
