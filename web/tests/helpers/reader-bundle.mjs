export async function readerBundleUrl(page) {
  return page.evaluate(`(() => {
    const urls = [...performance.getEntriesByType("resource").map((entry) => entry.name),
      ...[...document.querySelectorAll('script[type="module"][src]')].map((script) => script.src)];
    const match = urls.map((url) => new URL(url).pathname).find((path) => /(?:^|\\/)reader-[^/]+\\.js$/.test(path));
    return match || null;
  })()`);
}
