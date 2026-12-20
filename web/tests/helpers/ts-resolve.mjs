// The visual-markup TypeScript is written for Vite: it imports its siblings
// without an extension and imports types as values. Node's type stripping
// accepts neither, so the unit tests resolve such an import to the .ts file
// beside it and compile .ts files with TypeScript, which drops type imports.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      // A directory import (`./languages/markdown`) means its index.ts, as Vite reads it.
      if (error?.code === "ERR_UNSUPPORTED_DIR_IMPORT" && /^\.{1,2}\//.test(specifier)) return next(`${specifier}/index.ts`, context);
      if (error?.code !== "ERR_MODULE_NOT_FOUND" || !/^\.{1,2}\//.test(specifier) || /\.[a-z]+$/i.test(specifier)) throw error;
      return next(`${specifier}.ts`, context);
    }
  },
  load(url, context, next) {
    // Vite's `?raw` import of a stylesheet: the file's text as the default export.
    if (url.startsWith("file:") && /\.css\?raw$/.test(url)) {
      const path = fileURLToPath(url.slice(0, url.indexOf("?")));
      return { format: "module", source: `export default ${JSON.stringify(readFileSync(path, "utf8"))};`, shortCircuit: true };
    }
    if (!url.startsWith("file:") || !url.endsWith(".ts")) return next(url, context);
    const source = readFileSync(fileURLToPath(url), "utf8");
    const { outputText } = ts.transpileModule(source, {
      fileName: fileURLToPath(url),
      compilerOptions: {
        module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
        inlineSourceMap: Boolean(process.env.LIBREPAPER_WEB_COVERAGE),
        inlineSources: Boolean(process.env.LIBREPAPER_WEB_COVERAGE),
      },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});
