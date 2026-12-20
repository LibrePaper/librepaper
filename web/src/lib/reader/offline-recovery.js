import { loadStoredCopy } from "../offline-persistence.js";
import { openOfflineDatabase, requestResult, STATES, UPDATES } from "../offline-projects.js";
import { projectIdentity, projectIdentityKey } from "../project-identity.js";
import { checkDirectoryPath } from "../paths.js";
import { projectDirectory } from "../projection.js";
export { zip as archivePreviousSource } from "../zip.js";

// Read only the unscoped UUID copy. Its operations may have been made as an
// editor, so they never enter the live session or its role-scoped cache.
export async function readPreviousSource(documentId) {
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
    const { scratch } = loadStoredCopy(saved, rows);
    const { texts } = projectDirectory(scratch, null);
    // Allow collision suffixes beyond the creation limit, up to the ZIP filename limit.
    const entries = [...texts].filter(([path]) => !checkDirectoryPath({ max_path: 0xffff }, path));
    return entries.length ? { files: Object.fromEntries(entries), version: scratch.oplogVersion() } : null;
  } finally {
    database.close();
  }
}
