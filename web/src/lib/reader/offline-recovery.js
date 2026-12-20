import { LoroDoc } from "loro-crdt";
import { openOfflineDatabase, requestResult, STATES, UPDATES } from "../offline-projects.js";
import { projectIdentity, projectIdentityKey } from "../project-identity.js";
import { checkDirectoryPath } from "../paths.js";
import { projectDirectory } from "../projection.js";
export { zip as archivePreviousSource } from "../zip.js";

// Read only the unscoped UUID copy. Its operations may have been made as an
// editor, so they never enter the live session or its role-scoped cache.
export async function readPreviousSource({ documentId, live }) {
  if (!documentId) return null;
  const key = projectIdentityKey(projectIdentity({ documentId }));
  const database = await openOfflineDatabase();
  try {
    const transaction = database.transaction([STATES, UPDATES], "readonly");
    const [saved, rows] = await Promise.all([
      requestResult(transaction.objectStore(STATES).get(key)),
      requestResult(transaction.objectStore(UPDATES).index("project").getAll(key)),
    ]);
    if (!saved) return null;
    const copy = new LoroDoc();
    const snapshot = saved.version === 2 || saved.version === 3 ? saved.snapshot : saved;
    if (snapshot) copy.import(new Uint8Array(snapshot));
    const updates = [...(saved.updates || []), ...rows.map(row => row.update)];
    if (updates.length) copy.importBatch(updates.map(update => new Uint8Array(update)));
    if (live) {
      const comparison = live.oplogVersion().compare(copy.oplogVersion());
      if (comparison === 0 || comparison === 1) return null;
    }
    const { texts } = projectDirectory(copy, null);
    // Allow collision suffixes beyond the creation limit, up to the ZIP filename limit.
    const entries = [...texts].filter(([path]) => !checkDirectoryPath({ max_path: 0xffff }, path));
    return entries.length ? Object.fromEntries(entries) : null;
  } finally {
    database.close();
  }
}
