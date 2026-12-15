// The LaTeX renderer for paper mode. LaTeXML takes a few hundred
// milliseconds per compile, so unlike the other formats a block's HTML cannot
// be made inside `render`. `prepare` compiles in the background and fills a
// cache; `render` only reads it, and `onUpdate` asks the view to draw again.

/**
 * The position after the close tag that matches the div opening at `start`,
 * counting nested divs. -1 when the div never closes.
 * @param {string} html
 * @param {number} start
 * @returns {number}
 */
function divEnd(html, start) {
  const tag = /<(\/?)div\b[^>]*>/gi;
  tag.lastIndex = start;
  let depth = 0;
  for (let match = tag.exec(html); match !== null; match = tag.exec(html)) {
    depth += match[1] === "/" ? -1 : 1;
    if (depth === 0) return match.index + match[0].length;
  }
  return -1;
}

/**
 * Where LaTeXML's title header sits in a page: the `ltx_title_document` h1,
 * then the `ltx_authors` and `ltx_dates` divs, in page order. LaTeXML writes
 * the header from the preamble's \title, \author and \date, so it can appear
 * whether or not the source has \maketitle. A div runs to its matching close,
 * because the authors hold nested divs and spans.
 * @param {string} html
 * @returns {{ start: number, end: number, title: boolean }[]}
 */
function headerRanges(html) {
  /** @type {{ start: number, end: number, title: boolean }[]} */
  const ranges = [];
  const title = /<h1\b[^>]*\bltx_title_document\b[^>]*>[\s\S]*?<\/h1\s*>/i.exec(html);
  if (title) ranges.push({ start: title.index, end: title.index + title[0].length, title: true });
  for (const name of ["ltx_authors", "ltx_dates"]) {
    const open = new RegExp(`<div\\b[^>]*\\bclass\\s*=\\s*["'][^"']*\\b${name}\\b[^"']*["'][^>]*>`, "i").exec(html);
    if (!open) continue;
    const end = divEnd(html, open.index);
    if (end !== -1) ranges.push({ start: open.index, end, title: false });
  }
  return ranges.sort((a, b) => a.start - b.start);
}

/**
 * The title header of a LaTeXML page: the title h1, the authors div and the
 * dates div, concatenated in page order. "" when the page has no title h1.
 * @param {string} html
 * @returns {string}
 */
export function latexmlTitle(html) {
  const ranges = headerRanges(html);
  if (!ranges.some((range) => range.title)) return "";
  // Wrapped as the other formats' title blocks are, so the paper layer and the house style treat it as one.
  return '<header class="title-block">' + ranges.map(({ start, end }) => html.slice(start, end)).join("\n") + "</header>";
}

/**
 * The part of LaTeXML's page a block is drawn from: the inside of the
 * `ltx_document` article, else of the body. The page's own title header (see
 * `latexmlTitle`), its styles and its scripts are dropped, because the app
 * styles the document and the paper view must not bring a second stylesheet
 * along.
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
  let body = inner.replace(/<style\b[\s\S]*?<\/style\s*>/gi, "").replace(/<script\b[\s\S]*?<\/script\s*>/gi, "");
  // Removed from the last to the first, so the earlier offsets stay valid.
  for (const { start, end } of headerRanges(body).reverse()) body = body.slice(0, start) + body.slice(end);
  return body.trim();
}

/**
 * @typedef {{ main: string, texts: Record<string, string>, assets: Record<string, Uint8Array> }} LatexTree
 * @typedef {{ html: string, diagnostics?: { severity?: string }[] }} LatexResult
 * @typedef {{ tree: LatexTree, fragments: { key: string, source: string | (() => string), title?: boolean }[], whole: { source: string, split: (html: string) => Map<string, string> } | null }} LatexJob
 * A fragment with `title` stores the page's title header (`latexmlTitle`), not
 * its body: that is the TitleBlock, drawn as the document header. A fragment's
 * `source` may be a function, which is called only when that fragment compiles.
 */

/**
 * The wait before a job compiles is adaptive. While no fragment compile has
 * been timed it is `delay`. After that it is the smoothed duration of fragment
 * compiles (an exponential moving average, alpha 0.3, seeded by the first
 * timed compile), clamped to `[minDelay, delay]`. Slow compiles (about 1 s)
 * therefore wait the full `delay`, so a compile does not start mid-typing and
 * block the one the user needs; fast compiles (tens of ms) start after
 * `minDelay`. Only fragment compiles are timed: a whole-document compile, and a
 * failed or superseded fragment compile, leave the estimate unchanged.
 *
 * @param {{
 *   compile: (tree: LatexTree) => Promise<LatexResult>,
 *   setTimer?: (fn: () => void, ms: number) => any,
 *   clearTimer?: (id: any) => void,
 *   delay?: number,
 *   minDelay?: number,
 *   limit?: number,
 *   now?: () => number,
 * }} options
 */
export function createLatexPaperRenderer({ compile, setTimer = setTimeout, clearTimer = clearTimeout, delay = 300, minDelay = 40, limit = 500, now = () => performance.now() }) {
  // Keyed by the fragment source. A Map keeps insertion order, so the first
  // key is the least recently used: a hit is deleted and set again.
  /** @type {Map<string, string>} */
  const cache = new Map();
  const warned = new Set();
  // Past this many misses one whole-document compile is cheaper than that
  // many fragment compiles, each of which pays the preamble again.
  const WHOLE_MISSES = 3;
  // Smoothed duration of a fragment compile in ms, unset until one is timed.
  const ALPHA = 0.3;
  let estimate = /** @type {number | null} */ (null);

  let timer = /** @type {any} */ (null);
  let pending = /** @type {{ job: LatexJob, onUpdate: () => void } | null} */ (null);
  // A job whose timer has fired but that waits for the running compile.
  let queued = /** @type {{ job: LatexJob, onUpdate: () => void } | null} */ (null);
  let running = false;
  let compiled = false;
  // Counts prepare calls, so a running job can tell that a newer one exists.
  let generation = 0;
  // Counts clears only: a compile that started before a clear holds results
  // for the old inputs (say, before a figure arrived) and must not be cached.
  let epoch = 0;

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

  // Unlike render, this does not change the order: asking is not a use.
  /** @param {string} key */
  function has(key) {
    return cache.has(key);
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

  /** @param {number} ms */
  function observe(ms) {
    estimate = estimate === null ? ms : ALPHA * ms + (1 - ALPHA) * estimate;
  }

  // The wait before a job compiles. See the notes on createLatexPaperRenderer.
  function wait() {
    return estimate === null ? delay : Math.min(delay, Math.max(minDelay, estimate));
  }

  /** @param {{ job: LatexJob, onUpdate: () => void }} entry @param {number} mine */
  async function work({ job, onUpdate }, mine) {
    const era = epoch;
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
        if (era !== epoch) return;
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
    for (const { key, source, title } of misses) {
      if (cache.has(key)) continue;
      try {
        const text = typeof source === "function" ? source() : source;
        const started = now();
        const result = await compileSource(job.tree, text);
        if (era !== epoch) return;
        compiled = true;
        if (!failed(result)) observe(now() - started);
        // A failed compile keeps the block as source, and the empty entry stops
        // the same source being compiled again on every keystroke elsewhere.
        store(key, failed(result) ? "" : title ? latexmlTitle(result.html) : latexmlBody(result.html));
        onUpdate();
      } catch (error) {
        if (superseded(error) || era !== epoch) return;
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
    timer = setTimer(fire, wait());
  }

  // The project changed: nothing cached or scheduled applies to the new one.
  function clear() {
    cache.clear();
    epoch++;
    compiled = false;
    pending = null;
    queued = null;
    generation++;
    if (timer !== null) clearTimer(timer);
    timer = null;
  }

  return { render, has, prepare, clear };
}
