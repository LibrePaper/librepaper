import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { parse } from "./core.js";
import { createPositionMap } from "./positions.js";

const key = new PluginKey("librepaper-review");
const empty = DecorationSet.empty;
const integer = Number.isInteger;

function mappedRange(map, from, to, length) {
  if (!integer(from) || !integer(to)) return null;
  const start = map.toVisual(from, 1);
  const end = map.toVisual(to, -1);
  if (!integer(start) || !integer(end)) return null;
  const a = Math.max(0, Math.min(start, length));
  const b = Math.max(0, Math.min(end, length));
  return a < b ? [a, b] : null;
}

// Source attributes can lag after a local edit; compare positional structure
// while skipping immutable subtrees shared with the cached parsed document.
function samePositions(a, b) {
  if (a === b) return true;
  if (!a || !b || a.type !== b.type || a.nodeSize !== b.nodeSize || a.childCount !== b.childCount || a.text !== b.text) return false;
  for (let index = 0; index < a.childCount; index++) if (!samePositions(a.child(index), b.child(index))) return false;
  return true;
}
export function cachedReviewMap(doc, review, candidate) {
  return candidate?.source === review.source && (candidate.format == null || candidate.format === review.format) &&
    samePositions(doc, candidate.doc) ? candidate.map : null;
}
function reviewDecorations(doc, review, lookup) {
  if (!review || review.clean === true || typeof review.source !== "string") return empty;
  if (!review.comments?.length && !review.authors?.spans?.length && !review.authors?.length &&
      !review.changes?.length && !review.changes?.changes?.length && !review.gaps?.length && !review.changes?.gaps?.length) return empty;
  let map = cachedReviewMap(doc, review, lookup?.(review.source, review.format));
  try {
    if (!map) {
      const parsed = doc.type.schema.nodeFromJSON(parse(review.source, review.format));
      map = createPositionMap(parsed, review.source, review.format);
    }
  }
  catch { return empty; }
  const length = doc.content.size;
  const decorations = [];

  for (const comment of review.comments || []) {
    const range = mappedRange(map, comment.from, comment.to, length);
    if (!range) continue;
    const color = typeof comment.color === "string" && /^#[0-9a-f]{6}$/i.test(comment.color) ? comment.color : null;
    const classes = ["pm-review-comment"];
    if (comment.highlight) classes.push("pm-review-highlight");
    if (comment.selected) classes.push("pm-review-selected");
    decorations.push(Decoration.inline(range[0], range[1], {
      class: classes.join(" "),
      "data-review-comment": String(comment.id),
      ...(color && comment.highlight ? { style: `--pm-review-color: ${color}` } : {}),
    }));
  }

  const authorData = Array.isArray(review.authors) ? { spans: review.authors, only: null } : review.authors || {};
  const authorSpans = (authorData.spans || []).filter(span => authorData.only == null || span.key === authorData.only);
  for (const span of authorSpans) {
    const range = mappedRange(map, span.from, span.to, length);
    if (!range) continue;
    const color = typeof span.colour === "string" && /^#[0-9a-f]{6}$/i.test(span.colour) ? span.colour : null;
    decorations.push(Decoration.inline(range[0], range[1], {
      class: "pm-review-author",
      ...(span.title ? { title: String(span.title) } : {}),
      "data-review-author": String(span.key ?? ""),
      ...(color ? { style: `--pm-review-author: ${color}` } : {}),
    }));
  }

  {
    const changeState = Array.isArray(review.changes)
      ? { changes: review.changes, gaps: review.gaps || [] }
      : review.changes || { changes: [], gaps: review.gaps || [] };
    const changes = changeState.changes || [];
    const selectedChange = review.selectedChange ?? changeState.selected;
    const me = review.me ?? changeState.me;
    const owners = new Map(changes.map(change => [String(change.id), change]));
    for (const change of changes) {
      const range = mappedRange(map, change.from, change.to, length);
      if (!range) continue;
      const classes = ["pm-review-added"];
      if (change.who && change.who === me?.who) classes.push("pm-review-change-mine");
      if (String(change.id) === String(selectedChange)) classes.push("pm-review-change-selected");
      decorations.push(Decoration.inline(range[0], range[1], {
        class: classes.join(" "),
        "data-review-change": String(change.id),
        ...(change.author ? { title: String(change.author) } : {}),
      }));
    }
    for (const gap of changeState.gaps || []) {
      const at = map.toVisual(gap.at, 1);
      if (!integer(at) || at < 0 || at > length) continue;
      for (const fragment of gap.fragments || []) {
        if (!fragment.text) continue;
        const owner = owners.get(String(fragment.change));
        const selected = String(fragment.change) === String(selectedChange);
        decorations.push(Decoration.widget(at, () => {
          const node = document.createElement("del");
          const mine = owner?.who && owner.who === me?.who;
          node.className = `pm-review-removed${mine ? " pm-review-change-mine" : ""}${selected ? " pm-review-change-selected" : ""}`;
          node.dataset.reviewChange = String(fragment.change);
          if (owner?.author) node.title = String(owner.author);
          node.textContent = fragment.text;
          return node;
        }, { side: -1, key: `review:${fragment.id || fragment.change}:${at}:${fragment.text}` }));
      }
    }
  }
  return DecorationSet.create(doc, decorations);
}

function readState(state) {
  return key.getState(state) || { review: null, decorations: empty };
}

/** Create review decorations using native-source offsets and the current PM map. */
export function createReviewPlugin(review, lookup = null) {
  return new Plugin({
    key,
    state: {
      init: (_, state) => ({ review, decorations: reviewDecorations(state.doc, review, lookup) }),
      apply(tr, value, _oldState, newState) {
        const next = tr.getMeta(key);
        if (next !== undefined) return { review: next, decorations: reviewDecorations(newState.doc, next, lookup) };
        if (tr.docChanged) return { review: value.review, decorations: value.decorations.map(tr.mapping, tr.doc) };
        return value;
      },
    },
    props: {
      decorations(state) { return readState(state).decorations; },
      handleDOMEvents: {
        click(_view, event) {
          const target = event.target instanceof Element ? event.target : null;
          const comment = target?.closest?.("[data-review-comment]");
          if (comment) { readState(_view.state).review?.onComment?.(comment.getAttribute("data-review-comment")); return false; }
          const change = target?.closest?.("[data-review-change]");
          if (change) { readState(_view.state).review?.onChangeSelect?.(change.getAttribute("data-review-change")); return false; }
          return false;
        },
      },
    },
  });
}

/** Replace review data after a prop change without rebuilding editor state. */
export function updateReview(view, review) {
  if (!view || !key.getState(view.state)) return false;
  view.dispatch(view.state.tr.setMeta(key, review || null).setMeta("addToHistory", false));
  return true;
}

/** Comments alone can retain their already mapped PM decorations until host offsets arrive. */
export function keepsMappedComments(review) {
  return Boolean(review?.comments?.length && !review.clean && !review.tracked && !review.suggestOnly &&
    !review.authors?.length && !review.authors?.spans?.length && !review.gaps?.length &&
    !review.changes?.length && !review.changes?.changes?.length && !review.changes?.gaps?.length);
}
