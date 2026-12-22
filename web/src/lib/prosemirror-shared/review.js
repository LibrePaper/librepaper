import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

const key = new PluginKey("librepaper-v2-review"), empty = DecorationSet.empty;
const color = value => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : null;
function addSourceHighlight(result, map, length, item, attrs) {
  if (!Number.isInteger(item.from) || !Number.isInteger(item.to)) return;
  const fragments = map.fragments?.(item.from, item.to);
  if (fragments) {
    for (const { from, to } of fragments) result.push(Decoration.inline(from, to, attrs));
    return;
  }
  const from = map.toVisual(item.from, 1), to = map.toVisual(item.to, -1);
  if (!Number.isInteger(from) || !Number.isInteger(to)) return;
  const start = Math.max(0, Math.min(from, length)), end = Math.max(0, Math.min(to, length));
  if (start < end) result.push(Decoration.inline(start, end, attrs));
}

export function presenceDecorations(peers, map, length) {
  return peers.flatMap(peer => {
    const sourceHead = peer.head ?? peer.anchor;
    const classes = String(peer.colorClassName || "");
    const decorations = [];
    if (sourceHead !== peer.anchor) {
      const range = map.fit(Math.min(peer.anchor, sourceHead), Math.max(peer.anchor, sourceHead));
      if (range) addSourceHighlight(decorations, map, length, range, {
        class: `pm-peer-selection ${classes}`, "data-peer-name": peer.name || "",
      });
    }
    const head = map.toVisual(sourceHead, sourceHead > peer.anchor ? -1 : 1);
    if (!Number.isInteger(head)) return decorations;
    decorations.push(Decoration.widget(head, () => {
      const dom = document.createElement("span");
      dom.className = `pm-peer-caret ${classes}`; dom.dataset.peerName = peer.name || ""; return dom;
    }, { side: 1, key: `peer:${peer.peer}:${peer.name || ""}:${classes}` }));
    return decorations;
  });
}

function decorations(doc, review, lookup) {
  if (!review || typeof review.source !== "string") return empty;
  if (!review.peers?.length && !review.comments?.length && !review.authors?.spans?.length && !review.authors?.length &&
      !review.changes?.length && !review.changes?.changes?.length && !review.gaps?.length && !review.changes?.gaps?.length) return empty;
  const current = lookup?.();
  if (!current?.map || current.source !== review.source || current.format !== review.format || current.doc !== doc) return empty;
  const map = current.map, length = doc.content.size;
  const result = review.peers?.length ? presenceDecorations(review.peers, map, length) : [];
  const inline = (item, attrs) => addSourceHighlight(result, map, length, item, attrs);
  for (const item of review.comments || []) inline(item, {
    class: `pm-review-comment${item.highlight ? " pm-review-highlight" : ""}${item.selected ? " pm-review-selected" : ""}`,
    "data-review-comment": String(item.id),
    ...(item.highlight && color(item.color) ? { style: `--pm-review-color: ${item.color}` } : {}),
  });
  const authors = Array.isArray(review.authors) ? { spans: review.authors, only: null } : review.authors || {};
  for (const item of authors.spans || []) if (authors.only == null || authors.only === item.key) inline(item, {
    class: "pm-review-author", "data-review-author": String(item.key ?? ""),
    ...(item.title ? { title: String(item.title) } : {}),
    ...(color(item.colour) ? { style: `--pm-review-author: ${item.colour}` } : {}),
  });
  const changes = Array.isArray(review.changes) ? { changes: review.changes, gaps: review.gaps || [] }
    : review.changes || { changes: [], gaps: review.gaps || [] };
  const selected = review.selectedChange ?? changes.selected, me = review.me ?? changes.me;
  const owners = new Map((changes.changes || []).map(item => [String(item.id), item]));
  const classes = (base, id, owner) => `${base}${owner?.who && owner.who === me?.who ? " pm-review-change-mine" : ""}${String(id) === String(selected) ? " pm-review-change-selected" : ""}`;
  for (const item of changes.changes || []) inline(item, {
    class: classes("pm-review-added", item.id, item), "data-review-change": String(item.id),
    ...(item.author ? { title: String(item.author) } : {}),
  });
  for (const gap of changes.gaps || []) {
    const at = Number.isInteger(gap.at) ? map.toVisual(gap.at, 1) : null;
    if (!Number.isInteger(at) || at < 0 || at > length) continue;
    for (const fragment of gap.fragments || []) if (fragment.text) result.push(Decoration.widget(at, () => {
      const node = document.createElement("del"), owner = owners.get(String(fragment.change));
      node.className = classes("pm-review-removed", fragment.change, owner);
      node.dataset.reviewChange = String(fragment.change);
      if (owner?.author) node.title = String(owner.author);
      node.textContent = fragment.text;
      return node;
    }, { side: -1, key: `review:${fragment.id || fragment.change}:${at}:${fragment.text}` }));
  }
  return DecorationSet.create(doc, result);
}
const read = state => key.getState(state) || { review: null, decorations: empty };

export function isReviewUpdate(transaction) { return transaction.getMeta(key) !== undefined; }

/** Drain ProseMirror 1.44.4's pending DOM selection before an external view update. */
export function flushPendingSelection(view) {
  if (view.hasFocus() && !view.composing) view.domObserver.forceFlush(true);
}

/** The host supplies a source map for the exact document being decorated. */
export function createReviewPlugin(review, lookup) {
  return new Plugin({ key, state: {
    init: (_, state) => ({ review, decorations: decorations(state.doc, review, lookup) }),
    apply(tr, value, _oldState, state) {
      const next = tr.getMeta(key);
      if (next !== undefined) return { review: next, decorations: decorations(state.doc, next, lookup) };
      return tr.docChanged ? { review: value.review, decorations: value.decorations.map(tr.mapping, tr.doc) } : value;
    },
  }, props: {
    decorations: state => read(state).decorations,
    handleDOMEvents: { click(view, event) {
      const target = event.target instanceof Element ? event.target : null;
      const comment = target?.closest("[data-review-comment]"), change = target?.closest("[data-review-change]");
      if (comment) read(view.state).review?.onComment?.(comment.getAttribute("data-review-comment"));
      else if (change) read(view.state).review?.onChangeSelect?.(change.getAttribute("data-review-change"));
      return false;
    } },
  } });
}

/** Refresh host review without replacing state or adding history. */
export function updateReview(view, review) {
  if (!view || !key.getState(view.state)) return false;
  view.dispatch(view.state.tr.setMeta(key, review || null).setMeta("addToHistory", false));
  return true;
}
