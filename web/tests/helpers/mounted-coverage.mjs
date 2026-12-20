import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

// Resolve the map decoder through Svelte, which declares it as a dependency.
const { decode } = createRequire(import.meta.resolve("svelte/compiler"))("@jridgewell/sourcemap-codec");

function componentName(sourceDir, file) {
  const name = relative(sourceDir, file);
  if (!name.endsWith(".svelte") || isAbsolute(name) || name.startsWith(`..${sep}`)) return null;
  return name.split(sep).join("/");
}

function mappedPoints(chunk, out, sourceDir, lines) {
  const file = resolve(out, chunk.fileName);
  const map = chunk.map ?? JSON.parse(readFileSync(`${file}.map`, "utf8"));
  const sources = map.sources.map((source) => source == null
    ? null
    : componentName(sourceDir, resolve(dirname(file), map.sourceRoot ?? "", source)));

  // Both V8 offsets and source map columns count UTF-16 code units.
  const lineOffsets = [0];
  for (const newline of chunk.code.matchAll(/\r\n|[\n\r\u2028\u2029]/g)) {
    lineOffsets.push(newline.index + newline[0].length);
  }
  const points = [];
  for (const [index, segments] of decode(map.mappings).entries()) {
    for (const [column, source, originalLine] of segments) {
      const name = sources[source];
      if (!name) continue;
      if (!lines.has(name)) lines.set(name, new Map());
      const sourceLines = lines.get(name);
      if (!sourceLines.has(originalLine)) sourceLines.set(originalLine, { hit: false });
      points.push({ offset: lineOffsets[index] + column, line: sourceLines.get(originalLine) });
    }
  }
  if (!points.length) throw new Error(`No mapped .svelte positions in ${chunk.fileName}`);
  return points;
}

function markExecuted(points, functions) {
  // V8 emits nested ranges. A zero-count inner block overrides its executed
  // enclosing function or block.
  const ranges = functions.flatMap(({ ranges }) => ranges)
    .sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
  const enclosing = [];
  let next = 0;
  for (const { offset, line } of points) {
    while (next < ranges.length && ranges[next].startOffset <= offset) {
      const range = ranges[next++];
      while (enclosing.at(-1)?.endOffset <= range.startOffset) enclosing.pop();
      enclosing.push(range);
    }
    while (enclosing.at(-1)?.endOffset <= offset) enclosing.pop();
    if (enclosing.at(-1)?.count > 0) line.hit = true;
  }
}

export async function startMountedCoverage(command, { origin, out, bundle, sourceDir }) {
  const componentChunks = new Map();
  for (const { output } of [bundle].flat()) {
    for (const chunk of output) {
      if (chunk.type === "chunk" && chunk.moduleIds.some((id) => componentName(sourceDir, id))) {
        componentChunks.set(`/${chunk.fileName}`, chunk);
      }
    }
  }
  const points = new Map();
  const lines = new Map();
  await command("Profiler.enable");
  await command("Profiler.startPreciseCoverage", { callCount: true, detailed: true });

  // Counters reset on each take, so keep hits across all fixture navigations.
  const take = async () => {
    const { result } = await command("Profiler.takePreciseCoverage");
    for (const { url, functions } of result) {
      if (!url.startsWith(`${origin}/`)) continue;
      const chunk = componentChunks.get(new URL(url).pathname);
      if (!chunk) continue;
      if (!points.has(chunk)) points.set(chunk, mappedPoints(chunk, out, sourceDir, lines));
      markExecuted(points.get(chunk), functions);
    }
  };

  return {
    take,
    async report(fixture, expectedComponent) {
      await take();
      await command("Profiler.stopPreciseCoverage");
      await command("Profiler.disable");
      const rows = [...lines].sort(([a], [b]) => a.localeCompare(b))
        .map(([component, mapped]) => ({
          component,
          hit: [...mapped.values()].filter((line) => line.hit).length,
          mapped: mapped.size,
        }));
      if (!rows.some(({ component, hit }) => component === expectedComponent && hit > 0)) {
        throw new Error(`${fixture}: no executed source map points for ${expectedComponent}`);
      }
      console.log(`${fixture}: Chromium coverage of mapped .svelte lines in observed JS chunks (hit / mapped).`);
      console.log("A line is hit when at least one mapped generated position executed.");
      for (const { component, hit, mapped } of rows) console.log(`  ${hit}/${mapped}  ${component}`);
    },
  };
}
