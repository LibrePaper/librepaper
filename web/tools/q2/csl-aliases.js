import { styles } from "./csl-cache.js";

export function addCslAliases(q2, result) {
  const prefix = "/https:/raw.githubusercontent.com/citation-style-language/styles/master/";
  for (const [name, style] of styles) {
    result(q2.vfs_add_file(prefix + name, style));
  }
}
