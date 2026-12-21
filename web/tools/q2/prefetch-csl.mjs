// From web/: Q2_CSL_DIR=/path/to/cache node tools/q2/prefetch-csl.mjs style.csl
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const directory = process.env.Q2_CSL_DIR;
const styles = process.argv.slice(2);
if (!directory || !styles.length || styles.some(name => !/^[a-z0-9-]+\.csl$/.test(name))) {
  throw Error("Set Q2_CSL_DIR and pass one or more lowercase CSL filenames");
}
await mkdir(directory, { recursive: true });
for (const name of styles) {
  const response = await fetch("https://raw.githubusercontent.com/citation-style-language/styles/master/" + name, {
    redirect: "error",
  });
  if (!response.ok) throw Error(`CSL download failed for ${name} (HTTP ${response.status})`);
  await writeFile(join(directory, name), new Uint8Array(await response.arrayBuffer()));
}
