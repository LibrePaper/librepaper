// The LaTeX renderer for paper mode. LaTeXML takes a few hundred
// milliseconds per compile, so unlike the other formats a block's HTML cannot
// be made inside `render`. `prepare` compiles in the background and fills a
// cache; `render` only reads it, and `onUpdate` asks the view to draw again.

/**
 * The part of LaTeXML's page a block is drawn from: the inside of the
 * `ltx_document` article, else of the body. The page's own title header, its
 * styles and its scripts are dropped, because the app styles the document and
 * the paper view must not bring a second stylesheet along.
 * @param {string} html
 * @returns {string}
 */
export function latexmlBody(html) {
  let inner = html;
  const article = /<article\b[^>]*\bclass\s*=\s*["'][^"']*\bltx_document\b[^"']*["'][^>]*>/i.exec(html);
  if (article) {
    const start = article.index + article[0].length;
    const end = html.lastIndexOf("</article>");
    inner = html.slice(start, end > start ? end : html.length);
  } else {
    const body = /<body\b[^>]*>/i.exec(html);
    if (body) {
      const start = body.index + body[0].length;
      const end = html.lastIndexOf("</body>");
      inner = html.slice(start, end > start ? end : html.length);
    }
  }
  return inner
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, "")
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<h1\b[^>]*\bltx_title_document\b[^>]*>[\s\S]*?<\/h1\s*>/i, "")
    .trim();
}

/**
 * @typedef {{ main: string, texts: Record<string, string>, assets: Record<string, Uint8Array> }} LatexTree
 * @typedef {{ html: string, diagnostics?: { severity?: string }[] }} LatexResult
 * @typedef {{ tree: LatexTree, fragments: { key: string, source: string }[], whole: { source: string, split: (html: string) => Map<string, string> } | null }} LatexJob
 */

/**
 * @param {{
 *   compile: (tree: LatexTree) => Promise<LatexResult>,
 *   setTimer?: (fn: () => void, ms: number) => any,
 *   clearTimer?: (id: any) => void,
 *   delay?: number,
 *   limit?: number,
 * }} options
 */
export function createLatexPaperRenderer({ compile, setTimer = setTimeout, clearTimer = clearTimeout, delay = 300, limit = 500 }) {
  // Keyed by the fragment source. A Map keeps insertion order, so the first
  // key is the least recently used: a hit is deleted and set again.
  /** @type {Map<string, string>} */
  const cache = new Map();
  const warned = new Set();
  // Past this many misses one whole-document compile is cheaper than that
  // many fragment compiles, each of which pays the preamble again.
  const WHOLE_MISSES = 3;

  let timer = /** @type {any} */ (null);
  let pending = /** @type {{ job: LatexJob, onUpdate: () => void } | null} */ (null);
  // A job whose timer has fired but that waits for the running compile.
  let queued = /** @type {{ job: LatexJob, onUpdate: () => void } | null} */ (null);
  let running = false;
  let compiled = false;
  // Counts prepare calls, so a running job can tell that a newer one exists.
  let generation = 0;

  /** @param {string} key @param {string} html */
  function store(key, html) {
    cache.delete(key);
    cache.set(key, html);
    while (cache.size > limit) cache.delete(/** @type {string} */ (cache.keys().next().value));
  }

  /** @param {string} key */
  function render(key) {
    const html = cache.get(key);
    if (html === undefined) return "";
    cache.delete(key);
    cache.set(key, html);
    return html;
  }

  /** @param {unknown} error */
  function warn(error) {
    const message = error instanceof Error ? error.message : String(error);
    if (warned.has(message)) return;
    warned.add(message);
    console.warn(`LaTeX paper preview: ${message}`);
  }

  /** @param {unknown} error */
  const superseded = (error) => /** @type {any} */ (error)?.name === "Superseded";

  /**
   * @param {LatexTree} tree
   * @param {string} source
   * @returns {Promise<LatexResult>}
   */
  function compileSource(tree, source) {
    return compile({ main: tree.main, texts: { ...tree.texts, [tree.main]: source }, assets: tree.assets });
  }

  // A compile has failed when it gave no page. Error diagnostics alone do not
  // count: LaTeXML recovers from most errors, and real papers often report
  // some (an unsupported package in the preamble) while drawing every block.
  /** @param {LatexResult} result */
  const failed = (result) => !result?.html;

  /** @param {{ job: LatexJob, onUpdate: () => void }} entry @param {number} mine */
  async function work({ job, onUpdate }, mine) {
    const seen = new Set();
    const misses = job.fragments.filter((item) => {
      if (cache.has(item.key) || seen.has(item.key)) return false;
      seen.add(item.key);
      return true;
    });
    if (!misses.length) return;
    if (job.whole && (misses.length > WHOLE_MISSES || !compiled)) {
      try {
        const result = await compileSource(job.tree, job.whole.source);
        compiled = true;
        if (!failed(result)) {
          for (const [key, html] of job.whole.split(result.html)) store(key, html);
          onUpdate();
          return;
        }
        // A document that does not compile as a whole may still do so block
        // by block, so the fragments below get their turn.
      } catch (error) {
        if (superseded(error)) return;
        warn(error);
      }
      if (mine !== generation) return;
    }
    for (const { key, source } of misses) {
      if (cache.has(key)) continue;
      try {
        const result = await compileSource(job.tree, source);
        compiled = true;
        // A failed compile keeps the block as source, and the empty entry stops
        // the same source being compiled again on every keystroke elsewhere.
        store(key, failed(result) ? "" : latexmlBody(result.html));
        onUpdate();
      } catch (error) {
        if (superseded(error)) return;
        store(key, "");
        warn(error);
      }
      if (mine !== generation) return;
    }
  }

  // One compile at a time. When the timer fires during a compile the job
  // waits in `queued`, and the loop takes it as soon as the compile is done.
  async function drain() {
    running = true;
    try {
      while (queued) {
        const entry = queued;
        queued = null;
        try {
          await work(entry, generation);
        } catch (error) {
          warn(error);
        }
      }
    } finally {
      running = false;
    }
  }

  function fire() {
    timer = null;
    queued = pending;
    pending = null;
    if (queued && !running) drain();
  }

  /**
   * Schedules the compiles a job needs, after a quiet moment. The latest job
   * replaces any that has not started, so a burst of keystrokes compiles once.
   * @param {LatexJob} job
   * @param {() => void} [onUpdate]
   */
  function prepare(job, onUpdate = () => {}) {
    generation++;
    pending = { job, onUpdate };
    queued = null;
    if (timer !== null) clearTimer(timer);
    timer = setTimer(fire, delay);
  }

  // The project changed: nothing cached or scheduled applies to the new one.
  function clear() {
    cache.clear();
    compiled = false;
    pending = null;
    queued = null;
    generation++;
    if (timer !== null) clearTimer(timer);
    timer = null;
  }

  return { render, prepare, clear };
}
