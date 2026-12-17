import { quartoCellNodeView } from "./cell-node-view.js";

/** Bind cell NodeViews to the active source, project, result snapshot and labels. */
export function createQuartoCellIntegration({ labels = {}, project = null, quartoResults = null, resultsRevision = "", source = () => "", path = () => "main.qmd", editable = true, openSource = () => {} } = {}) {
  const refreshers = new Set();
  let savedResults = quartoResults;
  let revision = resultsRevision;
  const current = value => typeof value === "function" ? value() : value;
  const currentPath = () => current(path) || "main.qmd";
  const nodeViews = {
    quarto_cell: (node, view, getPos) => quartoCellNodeView({
      node,
      view,
      getPos,
      labels: { ...labels, resultsRevision: () => revision },
      project: () => current(project),
      results: () => typeof savedResults === "function" ? savedResults(currentPath()) : savedResults,
      source,
      path: currentPath,
      editable: Boolean(current(editable)),
      openSource,
      registerRefresh(refresh) { refreshers.add(refresh); return () => refreshers.delete(refresh); },
    }),
  };
  return {
    nodeViews,
    refresh() { for (const refresh of [...refreshers]) refresh(); },
    setResults(next, nextRevision = revision) {
      savedResults = next;
      revision = nextRevision;
      this.refresh();
    },
    destroy() { refreshers.clear(); },
  };
}
