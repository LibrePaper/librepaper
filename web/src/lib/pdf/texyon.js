// SVGs are image resources: document scripts and foreign content never enter
// the viewer's DOM. Keep unchanged image nodes through incremental updates.
export function createTexyon() {
  let pages = [];
  let column = null;
  function clear() {
    for (const page of pages) if (page) URL.revokeObjectURL(page.url);
    pages = [];
    column?.remove();
    column = null;
  }
  function update(message) {
    for (const item of message.changed) {
      if (!Number.isInteger(item.index) || item.index < 0 || item.index >= message.count) continue;
      if ((item.svg !== null && typeof item.svg !== "string") || !item.size?.every((n) => Number.isFinite(n) && n > 0)) continue;
      const previous = pages[item.index];
      if (previous) URL.revokeObjectURL(previous.url);
      const url = URL.createObjectURL(new Blob([item.svg ?? `<svg xmlns="http://www.w3.org/2000/svg" width="${item.size[0]}" height="${item.size[1]}"/>`], { type: "image/svg+xml" }));
      const element = document.createElement("img");
      element.className = "page";
      element.dataset.page = String(item.index + 1);
      element.alt = "";
      element.src = url;
      pages[item.index] = { element, url, size: item.size };
      previous?.element.replaceWith(element);
    }
    for (const page of pages.slice(message.count)) if (page) { URL.revokeObjectURL(page.url); page.element.remove(); }
    pages.length = message.count;
  }
  function render(stage, mode, presenting) {
    if (!column) { column = document.createElement("div"); column.className = "pages"; stage.replaceChildren(column); }
    const width = Math.max(1, document.documentElement.clientWidth - 32);
    const first = pages.find(Boolean);
    const scale = Number(mode) > 0 ? Number(mode) : mode === "page-actual" ? 1 : first ? Math.min(width / (first.size[0] * 96 / 72), mode === "page-fit" ? innerHeight / (first.size[1] * 96 / 72) : Infinity) : 1;
    column.dataset.scale = String(scale);
    for (const page of pages) {
      if (!page) continue;
      page.element.style.cssText = `display:block;width:${page.size[0] * 96 / 72 * scale}px;height:${page.size[1] * 96 / 72 * scale}px;margin:0 auto ${presenting ? 0 : 16}px;background:white`;
      if (page.element.parentNode !== column) column.append(page.element);
    }
  }
  return { clear, update, render };
}
