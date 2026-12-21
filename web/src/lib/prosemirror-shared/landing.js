import { Plugin } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

// Preview can navigate the editor while keeping keyboard focus in its iframe.
// Only an explicit selection request should reveal a position. Recompiling a
// document or synchronizing a wheel scroll must not move the user's viewport.
export function createLanding() {
  let timer;
  const plugin = new Plugin({
    state: {
      init: () => DecorationSet.empty,
      apply(tr, previous) {
        const flash = tr.getMeta(plugin);
        if (flash) return flash;
        return tr.docChanged ? DecorationSet.empty : previous;
      },
    },
    props: { decorations: state => plugin.getState(state) },
  });

  function select(view, selection, focus, flashMs) {
    clearTimeout(timer);
    const { $head } = selection;
    let flash = DecorationSet.empty;
    if (Number.isFinite(flashMs) && flashMs > 0 && $head.depth && $head.parent.isTextblock) {
      flash = DecorationSet.create(view.state.doc, [
        Decoration.node($head.before(), $head.after(), { class: "pm-landing-flash" }),
      ]);
      timer = setTimeout(() => {
        view.dispatch(view.state.tr.setMeta(plugin, DecorationSet.empty));
      }, flashMs);
    }
    view.dispatch(view.state.tr.setSelection(selection).setMeta(plugin, flash));
    const scroller = view.dom.closest(".pm-app-scroll");
    if (scroller) {
      const { top, bottom } = scroller.getBoundingClientRect(), caret = view.coordsAtPos(selection.head);
      if (caret.top < top + 24 || caret.bottom > bottom - 24) scroller.scrollTop += (caret.top + caret.bottom - top - bottom) / 2;
    }
    if (focus) view.focus();
    return true;
  }
  return { plugin, select, destroy: () => clearTimeout(timer) };
}
