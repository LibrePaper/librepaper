// Optional local compiler adapters for rendered fallback previews.
// The standalone trial deliberately has no network/package access.
export async function compileLatex(tree) {
  if (location.protocol === "file:") throw new Error("LaTeXML preview needs the local web server.");
  const { compile } = await import("../../web/src/lib/latex/html.js");
  return compile(tree, {
    base: new URL("./latex/", document.baseURI).href,
    settings: {},
    warm: true,
  });
}

export async function loadTypst() {
  if (location.protocol === "file:") throw new Error("Typst preview needs the local web server.");
  const response = await fetch(new URL("./typst.wasm", document.baseURI));
  if (!response.ok) throw new Error(`Could not load the local Typst compiler (${response.status}).`);
  const bytes = await response.arrayBuffer();
  const { createTypstPaperRenderer } = await import("../../web/src/lib/paper/typst-renderer.js");
  return createTypstPaperRenderer(bytes, {
    fetchNeeds: async () => false,
    fetchBytes: async () => { throw new Error("External Typst packages are disabled in the standalone trial."); },
  });
}
