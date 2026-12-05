<script>
  import { Tabs } from "@skeletonlabs/skeleton-svelte";
  import Chat from "../Chat.svelte";
  import Comments from "../Comments.svelte";
  import PanelTabs from "../PanelTabs.svelte";
  import IconButton from "../IconButton.svelte";
  import { m } from "../../lib/paraglide/messages.js";

  let {
    messages = [], connected = false, canPost = false, onsend = undefined,
    more = false, loadingOlder = false, loadError = "", canClear = false, onloadolder = undefined, onclear = undefined,
    comments = [], identity = "", commentingAs = m.common_anonymous(),
    canModerate = false, canComment = true,
    onreveal = undefined, onresolve = undefined, ondelete = undefined,
    ondeletemany = undefined, onreply = undefined, onedit = undefined, onagent = undefined, pending = undefined,
    unreadChat = false, selected = "", tab = $bindable("comments"),
    // The comment filter, shared by both tabs so that they show the same status.
    commentStatus = $bindable("open"),
    // The traversal, as `lib/reader/annotations.svelte.js` keeps it: the
    // catalogue's own counts, whether there is another page, and whether
    // the last request for one failed. The panel shows these rather than
    // counting the rows it was handed, which are a prefix.
    page = null, onloadmore, onloadreplies,
    // Editors only: attaching a selection to a comment.
    onattach = undefined, attachable = false,
    // The draft being written, which belongs to the Comments tab whatever it
    // will become.
    composing = null, needsLogin = false, signInHref = "", oncommentsend = undefined, oncommentcancel = undefined,
    // Starts a comment on the whole document, from the Comments tab's header.
    oncommentdocument = undefined,
  } = $props();
  // View-only links never see the chat, so there is no tab for it.
  const VIEWS = $derived([
    ...(canComment ? [{ id: "chat", label: m.common_chat() }] : []),
    { id: "comments", label: m.common_comments() },
    { id: "highlights", label: m.collaboration_highlights() },
  ]);
  $effect(() => { if (!canComment && tab === "chat") tab = "comments"; });
  const common = () => ({ identity, commentingAs, canModerate, canComment,
    onreveal, onresolve, ondelete, ondeletemany,
    onreply, onedit, onagent, pending, selected,
    page, onloadmore, onloadreplies, onattach, attachable });
</script>

<!-- The strip, its ids and the layout of a pane are PanelTabs', shared with
     the agent panel. What is left here is what the tabs contain. -->
<section class="collaboration panel panel-tabbed" aria-label={m.common_collaboration()}>
  {#snippet clearChat()}
    <IconButton icon="trash" label={m.collaboration_clear_chat()} tone="plain" size="btn-icon-sm" onclick={() => onclear?.()} />
  {/snippet}
  <PanelTabs id="collaboration" label={m.collaboration_views_label()} listClass="collab-tabs"
             tabs={VIEWS.map((view) => ({ ...view,
               dot: view.id === "chat" && unreadChat ? m.collaboration_unread() : "" }))}
             value={tab} onchange={(value) => (tab = value)}
             actions={tab === "chat" && canClear && messages.length > 0 ? clearChat : undefined}>
    <Tabs.Content value="chat"><Chat {messages} {more} {loadingOlder} {loadError} {onloadolder} {connected} {canPost} {onsend} /></Tabs.Content>
    <Tabs.Content value="comments">
      <Comments {...common()} {comments} filter="comments" cardIdPrefix="collaboration-comment"
        bind:status={commentStatus}
        {composing} {needsLogin} {signInHref} onsend={oncommentsend} oncancel={oncommentcancel}
        onwholedocument={oncommentdocument} />
    </Tabs.Content>
    <Tabs.Content value="highlights">
      <Comments {...common()} {comments} filter="highlights" title={m.collaboration_highlights()}
        cardIdPrefix="collaboration-highlight" bind:status={commentStatus}
        hint={m.collaboration_highlight_hint()} empty={m.collaboration_highlights_empty()} />
    </Tabs.Content>
  </PanelTabs>
</section>
