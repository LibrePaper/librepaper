// Snapshot updater for the Markdown task-parser goldens of the visual-markup corpus. It
// writes the tokens tokenizeSource() gives today. Run it after an intended change
// to the visual tokens, then review the golden diff (git diff of
// web/tests/fixtures/visual-tokens/golden): a change you did not mean to make
// shows there. It does not decide what is right; the reviewed diff does.
//
// Run from web/: node --experimental-transform-types --import ./tests/helpers/ts-resolve.mjs tools/visual-golden.mjs
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tokenizeSource } from "../src/lib/visual-markup/core/tokenize.ts";
import { markdown } from "../src/lib/visual-markup/languages/markdown/index.ts";
import { GOLDEN_DIR, goldenPath, loadCorpus, readCorpusSource, serializeTokens } from "../tests/helpers/visual-tokens.mjs";

const corpus = loadCorpus().filter(entry => entry.language === "markdown");
mkdirSync(GOLDEN_DIR, { recursive: true });

// Goldens of files that left the corpus go too, so the directory matches it.
const wanted = new Set(corpus.map(entry => `${entry.name}.json`));
for (const file of readdirSync(GOLDEN_DIR)) {
  if (!wanted.has(file)) rmSync(join(GOLDEN_DIR, file));
}

for (const entry of corpus) {
  const source = readCorpusSource(entry);
  const tokens = tokenizeSource(markdown, source);
  if (!tokens) throw new Error(`${entry.name}: no Markdown tokens`);
  writeFileSync(goldenPath(entry), serializeTokens(tokens));
  console.log(`${entry.name}: ${tokens.length} top-level tokens`);
}
console.log(`wrote ${corpus.length} golden files to ${GOLDEN_DIR}`);
