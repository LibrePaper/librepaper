import { bibliographyTargets, planDoiImport, planZoteroImport } from "./bibliography.js";
import { checkPlacement } from "./file-manager.js";
import { formatOf } from "./formats.js";
import { toLf } from "./line-endings.js";
import { m } from "./paraglide/messages.js";
import { changedRange } from "./typst-language/module.js";

export function bibliographyFormat(path) {
  const format = formatOf(path);
  if (format === "quarto") return "markdown";
  return format === "html" ? "" : format;
}

function bibliographyImportTarget(project, activeFile, activePath, entry) {
  const { texts } = project.tree();
  // Register in the preview's file when it shares the citing file's format.
  const entryId = entry && bibliographyFormat(entry) === bibliographyFormat(activePath) ? project.idOf(entry) : "";
  const regPath = entryId ? entry : activePath;
  const regId = entryId || activeFile;
  const reg = project.textOf(regId);
  return { regId, reg, target: {
    source: reg?.toString() || "", targetPath: regPath, texts,
    format: bibliographyFormat(regPath), chapterPath: activePath,
    chapterText: project.textOf(activeFile)?.toString() || "",
    entryPath: entry || "", entryText: (entry && texts[entry]) || "",
  } };
}

export function bibliographyImportTargets(project, activeFile, activePath, entryPath) {
  return bibliographyTargets(bibliographyImportTarget(project, activeFile, activePath, entryPath).target);
}

/** Prepare edits and check all planned file creations before the editor writes. */
export function planBibliographyImports(project, { activeFile, activePath, entryPath, kind, records, bibPath, rules }) {
  const { regId, reg, target } = bibliographyImportTarget(project, activeFile, activePath, entryPath);
  if (!reg) throw new Error(m.project_session_file_changed());
  const texts = { ...target.texts };
  const keys = [];
  const bibliographies = new Set();
  let source = target.source;
  let registration;
  let registrationCount = 0;
  for (const record of records) {
    const where = { ...target, texts, source, bibPath,
      chapterText: activeFile === regId ? source : target.chapterText,
      entryText: target.entryPath === target.targetPath ? source : target.entryText,
    };
    const plan = kind === "zotero"
      ? planZoteroImport({ ...where, item: record })
      : planDoiImport({ ...where, entry: record });
    keys.push(plan.key);
    bibliographies.add(plan.path);
    // Existing files preserve their trailing whitespace, as the Source append does.
    texts[plan.path] = plan.create ? toLf(plan.bibtex) : texts[plan.path] + toLf(plan.addition);
    if (plan.registration) {
      const { from, to, insert } = plan.registration;
      source = source.slice(0, from) + toLf(insert) + source.slice(to);
      registration = plan.registration;
      registrationCount++;
    }
  }
  if (registrationCount > 1) registration = changedRange(target.source, source);
  const edits = new Map();
  if (registration) edits.set(regId, [registration]);
  const creations = new Map();
  for (const path of bibliographies) {
    const bibId = project.idOf(path);
    if (!Object.hasOwn(target.texts, path)) {
      creations.set(path, texts[path]);
      continue;
    }
    const original = target.texts[path];
    if (!bibId || project.textOf(bibId)?.toString() !== original) throw new Error(m.project_session_file_changed());
    if (texts[path] === original) continue;
    const end = original.length;
    edits.set(bibId, [...(edits.get(bibId) ?? []), { from: end, to: end, insert: texts[path].slice(end) }]);
  }
  if (creations.size) {
    project.assertCanAddText();
    const files = [...project.list()];
    const folders = project.folders();
    const placementRules = rules ?? { text_extensions: [".bib"] };
    for (const path of creations.keys()) {
      const file = { kind: /** @type {const} */ ("text"), path };
      if (checkPlacement(placementRules, file, files, folders) !== path) throw new Error(m.project_session_file_changed());
      files.push({ ...file, id: "" });
    }
  }
  const bias = registration && regId === activeFile ? (registration.from === 0 ? 1 : -1) : null;
  return { edits, creations, keys, bias };
}
