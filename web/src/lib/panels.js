import { m } from "./paraglide/messages.js";

// The column's panels: what each one is called, the icon it is known by, and
// who is offered it.
//
// One list, because a panel is shown in three places -- the rail beside the
// column, the row along the bottom of a narrow window, and the column itself
// -- and a panel that differs between them is a panel a reader cannot
// recognize when the window changes shape. It used to be three lists: the
// labels here, the icons beside them, and a third copy of who may see each
// one written again as conditions in the column's markup, where a rule that
// disagreed with this one would silently show an empty panel.
//
// `when` is asked about the reader, not about the document: `mayEdit` is the
// role the document answers with, and `editing` whether the source pane is
// open.
export const TABS = [
  { id: "files", says: m.common_files(), icon: "folder", when: (who) => who.mayEdit },
  { id: "outline", says: m.common_outline(), icon: "list", when: (who) => who.mayEdit },
  // Everyone who can see the files can search them. Replacing is limited inside
  // the panel, to whoever may edit.
  { id: "search", says: m.common_search(), icon: "search" },
  { id: "collaboration", says: m.common_collaboration(), icon: "comment" },
  { id: "changes", says: m.common_changes(), icon: "pencil" },
  // The agent edits the document for whoever runs it, and runs only in the
  // desktop app: a suggester's changes are tracked, so it is not offered. A
  // host can turn agents off, and then nobody is offered it.
  { id: "agent", says: m.common_agent(), icon: "bot", when: (who) => who.agents !== false && !who.suggestOnly },
  // History is readable by link-holders too: reviewers need the “since”
  // view even when they cannot edit or restore the live source.
  { id: "history", says: m.common_history(), icon: "history" },
  // Every project that can be edited has a Git panel. A web project cannot
  // run git: its panel sets up the GitHub Action that does.
  { id: "git", says: m.panels_git(), icon: "git-branch", when: (who) => who.mayEdit && !who.suggestOnly },
  { id: "dropbox", says: m.dropbox_title(), icon: "cloud", when: (who) => who.mayEdit && !who.suggestOnly && who.dropboxConfigured },
  { id: "share", says: m.common_share(), icon: "users", when: (who) => who.canSeeSharing || who.canPublish },
  // Last, because it comes and goes with the source pane: at the end of the
  // rail its arrival moves nothing else.
  { id: "diagnostics", says: m.common_diagnostics(), icon: "triangle-alert", when: (who) => who.editing },
];

// What a role is offered, where that is less than what the conditions above
// would otherwise allow. Somebody holding a read link is given the files, read
// only, and the pending changes in them. A link holder already holds every
// source file, because the server sends the whole project to render it, so the
// explorer hides nothing from them and a document with several files is not
// reduced to its main one. They are offered search across those files too, which
// reads and does not replace. They cannot change a file, so there is no other
// panel they could act in. A commenter is given the same files, search and
// changes and the comments, and nothing else -- not the agent, not the history,
// none of which a comment link can touch.
//
// An editor and an owner are not named here: what they are offered is the
// `when` rules alone. Neither is a role nobody has answered with yet -- the
// document always says which one this caller holds, so no role means the
// document has not answered, and a rail drawn then is one audience's
// furniture put up and taken down again as soon as the reply lands.
const ROLE_PANELS = {
  reader: ["files", "search", "changes"],
  commenter: ["files", "search", "collaboration", "changes"],
  "": [],
};

// Every panel this browser is offered, in rail order.
export const tabsFor = (who) => {
  const only = ROLE_PANELS[who?.role || ""];
  return only
    ? TABS.filter((tab) => only.includes(tab.id))
    : TABS.filter((tab) => !tab.when || tab.when(who));
};

// The same rail, one level up: the places in an account rather than the panels
// in a document. The landing page draws these through the same components, so
// the column of icons does not move when a project is opened -- only what is
// written in it changes.
//
// Two of the icons are borrowed from the list above on purpose. `history` is
// Recent here and History there, `users` is Shared with me here and Share
// there; in both cases the icon means the same thing one level apart, which is
// the rule that lets the rail be read as one thing across the navigation.
export const PROJECT_TABS = [
  { id: "projects", says: m.common_projects(), icon: "folder" },
  { id: "recent", says: m.common_recent(), icon: "history" },
  { id: "shared", says: m.panels_shared(), icon: "users" },
  { id: "favorites", says: m.common_favorites(), icon: "star" },
  { id: "templates", says: m.common_templates(), icon: "layout-template" },
  // Last, and after a gap the stylesheet puts there: the trash is a place you
  // go on purpose, and never the one you land on next to Favorites by being
  // slightly off with the pointer.
  { id: "trash", says: m.panels_trash(), icon: "trash" },
];

export const PROJECT_TAB_IDS = PROJECT_TABS.map((tab) => tab.id);

// The element a rail button controls, named the same way wherever it is drawn
// so the two rails point at the one panel rather than at two guesses.
export const slotId = (id) => `sidebar-panel-${id}`;
