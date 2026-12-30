// Weavon converts Pandoc-style documents in the browser, as WebAssembly. The
// module, weavon.wasm (MIT OR Apache-2.0), is pinned in assets.lock and
// released by LibrePaper/wasm-upstream. It is fetched from the asset mirror,
// and its JavaScript loader is bundled from web/glue. Conversions run in their
// own worker so they never block the editor, and a trap only costs that worker.
import { createWeavon, WeavonError, ResultCode } from "../../../glue/weavon.js";
import { verifiedModuleBytes } from "../renderer-wasm.js";
import { resolveIn } from "./files.js";

// Weavon assumes 80 columns where Pandoc uses 72, and the widths of some table
// columns come from it, so every call says 72 and the output matches Pandoc's.
const LAYOUT = Object.freeze({ compat: "pandoc-3.15", columns: 72 });

/// A conversion Weavon reported as an error, as opposed to the module failing.
/// The worker stays usable after this one.
export class ConversionFailure extends Error {}

/// A ready converter from the module's bytes (or a Response holding them).
/// `convert(options, files)` resolves { output, warnings, stderr } and throws a
/// ConversionFailure when the document cannot be converted. A trap inside the
/// module is rethrown, and the instance is not usable after.
export async function createConverter(source) {
  const weavon = await createWeavon(source);
  return {
    async convert(options, files) {
      const input = inputOf(options, files);
      const readFile = projectReader(files, options["resource-path"]?.[0] ?? ".");
      let result;
      try {
        result = weavon.convertBytesWithLog({ ...callOptions(options), input, readFile });
      } catch (error) {
        if (error instanceof WeavonError && error.code !== ResultCode.PANIC) throw new ConversionFailure(error.message);
        throw error;
      }
      if (!result.output.length) throw new ConversionFailure("Weavon wrote no output");
      return { output: result.output.slice(), warnings: result.log ?? [], stderr: "" };
    },
  };
}

/// The Pandoc defaults-file options under Weavon's names, without the undefined ones.
function callOptions(options) {
  const call = {
    from: options.from,
    to: options.to,
    standalone: options.standalone,
    variables: options.variables,
    metadata: options.metadata,
    citeMethod: options["cite-method"],
    numberSections: options["number-sections"],
    ...LAYOUT,
  };
  return Object.fromEntries(Object.entries(call).filter(([, value]) => value !== undefined));
}

function inputOf(options, files) {
  const name = options["input-files"]?.[0];
  if (!name || !Object.hasOwn(files || {}, name)) throw new ConversionFailure(`The file ${JSON.stringify(name)} is not in the project`);
  const value = files[name];
  return typeof value === "string" ? value : new TextDecoder().decode(value);
}

/// Weavon asks for a file by the path the document wrote, relative to the
/// resource folder; a path outside the project, or one not in it, gives null.
function projectReader(files, folder) {
  return (path) => {
    const project = resolveIn(folder, path);
    return project !== null && Object.hasOwn(files, project) ? files[project] : null;
  };
}

let ready = null;

// `onstart` runs once the module is ready, just before the conversion begins.
async function convertOnce(url, options, files, onstart) {
  if (!ready) {
    ready = verifiedModuleBytes(url).then(createConverter).catch((error) => {
      ready = null;
      throw error;
    });
  }
  const converter = await ready;
  onstart();
  return converter.convert(options, files);
}

// Imported by tests in Node, where there is no worker scope to listen on.
/** @type {any} */
const WorkerScope = Reflect.get(globalThis, "WorkerGlobalScope");
/** @type {{ onmessage: ((event: MessageEvent) => void) | null, postMessage: (message: unknown, transfer?: Transferable[]) => void } | null} */
const scope = WorkerScope && self instanceof WorkerScope ? /** @type {any} */ (self) : null;
if (scope) {
  scope.onmessage = async ({ data: { id, url, options, files } }) => {
    try {
      const result = await convertOnce(url, options, files, () => scope.postMessage({ id, started: true }));
      scope.postMessage({ id, result }, [result.output.buffer]);
    } catch (error) {
      // After a trap the module's memory is in an unknown state, so the client
      // is told to discard this worker.
      scope.postMessage({ id, error: error?.message || String(error), fatal: !(error instanceof ConversionFailure) });
    }
  };
}
