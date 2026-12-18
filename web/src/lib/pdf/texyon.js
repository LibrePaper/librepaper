import { viewerScale } from "./fit.js";

// SVGs are image resources: document scripts and foreign content never enter
// the viewer's DOM. Keep unchanged image nodes through incremental updates.
export function createTexyon(marker) {
  let pages = [];
  let column = null;
  function clear(remove = true) {
    for (const page of pages) if (page) URL.revokeObjectURL(page.url);
    pages = [];
    if (remove) column?.remove();
    column = null;
  }
  function update(message) {
    for (const item of message.changed) {
      if (!Number.isInteger(item.index) || item.index < 0 || item.index >= message.count) continue;
      if ((item.svg !== null && typeof item.svg !== "string") || !item.size?.every((n) => Number.isFinite(n) && n > 0)) continue;
      const previous = pages[item.index];
      if (previous) URL.revokeObjectURL(previous.url);
      const url = URL.createObjectURL(new Blob([item.svg ?? `<svg xmlns="http://www.w3.org/2000/svg" width="${item.size[0]}" height="${item.size[1]}"/>`], { type: "image/svg+xml" }));
      const element = previous?.element ?? document.createElement("img");
      element.className = "page";
      element.dataset.page = String(item.index + 1);
      element.alt = "";
      element.src = url;
      pages[item.index] = { element, url, size: item.size };
    }
    for (const page of pages.slice(message.count)) if (page) { URL.revokeObjectURL(page.url); page.element.remove(); }
    pages.length = message.count;
  }
  function render(stage, mode, presenting, spread, sidebar) {
    if (!column) { column = document.createElement("div"); column.className = "pages"; stage.replaceChildren(column); }
    column.className = spread ? "pages spread" : "pages";
    const widest = Math.max(1, ...pages.map(page => page.size[0]));
    const tallest = Math.max(1, ...pages.map(page => page.size[1]));
    const scale = viewerScale(mode, document.documentElement.clientWidth,
      document.documentElement.clientHeight, widest, tallest,
      { columns: spread ? 2 : 1, sidebar, bleed: presenting });
    column.dataset.scale = String(scale / (96 / 72));
    for (const page of pages) {
      if (!page) continue;
      page.element.style.cssText = `display:block;margin-inline:auto;width:${page.size[0] * scale}px;height:${page.size[1] * scale}px;--page-height:${page.size[1] * scale}px`;
      if (page.element.parentNode !== column) column.append(page.element);
    }
  }
  function pointFromClient(clientX, clientY) {
    const element = document.elementFromPoint(clientX, clientY)?.closest?.(".page[data-page]");
    if (!(element instanceof HTMLImageElement)) return null;
    const page = pages[Number(element.dataset.page) - 1];
    if (!page || page.element !== element) return null;
    const rect = element.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return null;
    return { page: Number(element.dataset.page), x: (clientX - rect.left) * page.size[0] / rect.width,
      y: (clientY - rect.top) * page.size[1] / rect.height };
  }
  function locatePoint(number, x, y, flash = true) {
    const page = pages[Number(number) - 1];
    if (!page || !Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) return false;
    const rect = page.element.getBoundingClientRect();
    const clientX = rect.left + Number(x) * rect.width / page.size[0];
    const clientY = rect.top + Number(y) * rect.height / page.size[1];
    if (flash || clientX < 0 || clientX > innerWidth || clientY < 0 || clientY > innerHeight) {
      scrollTo({ top: scrollY + clientY - innerHeight / 3, behavior: "smooth" });
    }
    if (flash) marker?.(scrollX + clientX, scrollY + clientY);
    return true;
  }
  return { clear, update, render, pointFromClient, locatePoint };
}
