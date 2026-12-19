export async function loadTypst(project = null) {
  if (project) {
    const { verifiedModuleBytes } = await import("../renderer-wasm.js");
    const { createTypstPaperRenderer } = await import("../paper/typst-renderer.js");
    return createTypstPaperRenderer(await verifiedModuleBytes(globalThis.LIBREPAPER_MODULES?.typst));
  }
  if (location.protocol === "file:") throw new Error("Typst preview needs the local web server.");
  const response = await fetch(new URL("./typst.wasm", document.baseURI));
  if (!response.ok) throw new Error(`Could not load the local Typst compiler (${response.status}).`);
  const bytes = await response.arrayBuffer();
  const { createTypstPaperRenderer } = await import("../paper/typst-renderer.js");
  return createTypstPaperRenderer(bytes, {
    fetchNeeds: async () => false,
    fetchBytes: async () => { throw new Error("External Typst packages are disabled in the standalone trial."); },
  });
}
