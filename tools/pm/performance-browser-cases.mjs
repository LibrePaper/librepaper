import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpus, arch, platform, release } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FORMATS = ["latex", "typst", "markdown", "quarto"];
const WORKLOADS = ["short-article", "large-paper-100k", "long-chapter-1531", "book-sized", "citation-heavy", "hundreds-equations"];
const repeat = (text, count) => Array.from({ length: count }, (_, index) => text.replaceAll("{i}", String(index + 1))).join("");
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const relevantPaths = ["web/src", "web/tests/browser/prosemirror-browser.mjs", "tools/pm", "web/package.json"];

function gitRunMetadata() {
  try {
    const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot, encoding: "utf8" }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=normal", "--", ...relevantPaths], {
      cwd: repositoryRoot, encoding: "utf8",
    }).trim().length > 0;
    return { revision, relevantCodeDirty: dirty };
  } catch {
    return { revision: null, relevantCodeDirty: null };
  }
}

function sourceDigest(source) {
  return createHash("sha256").update(source, "utf8").digest("hex");
}

async function runMetadata(page, benchmark, parameters, records) {
  const browser = page.context().browser();
  return {
    benchmark,
    ...gitRunMetadata(),
    os: { platform: platform(), release: release(), arch: arch() },
    cpuModel: cpus()[0]?.model ?? null,
    browser: browser ? { name: browser.browserType().name(), version: browser.version() } : null,
    parameters,
    records: records.map(({ format, workload, sourceSha256 }) => ({ format, workload, sourceSha256 })),
  };
}

function bodyFor(name, format) {
  const heading = format === "latex" ? title => `\\section{${title}}` : format === "typst" ? title => `= ${title}` : title => `# ${title}`;
  const marker = "PERFEDITTARGET editable warm-typing sentence.";
  if (name === "short-article") {
    return [heading("Performance fixture"), "Stable unaffected paragraph for layout sampling.", marker,
      repeat("A short article paragraph with ordinary prose, a citation [@sample2020], and repeated words.\n\n", 22)].join("\n\n");
  }
  if (name === "large-paper-100k") {
    return [heading("Large paper"), "Stable unaffected paragraph for layout sampling.", marker,
      repeat(" A realistic paper contains sentences, punctuation, citations, and hard wrapped source lines. {i}", 1200).slice(0, 100000)].join("\n\n");
  }
  if (name === "long-chapter-1531") {
    const lines = Array.from({ length: 1531 }, (_, i) => `Chapter line ${i + 1}: a sentence long enough to exercise source mapping and paragraph layout without unusual syntax.`);
    return [heading("Long chapter"), "Stable unaffected paragraph for layout sampling.", marker, lines.join("\n")].join("\n\n");
  }
  if (name === "book-sized") {
    const chapters = Array.from({ length: 12 }, (_, chapter) => `${heading(`Chapter ${chapter + 1}`)}\n\n${repeat(`Chapter ${chapter + 1} prose with stable editing content, repeated words, and references. {i}\n\n`, 400)}`).join("\n\n");
    return [heading("Book"), "Stable unaffected paragraph for layout sampling.", marker, chapters].join("\n\n");
  }
  if (name === "citation-heavy") {
    const cite = format === "latex" ? i => `\\cite{ref${i}}` : format === "typst" ? i => `@ref${i}` : i => `[@ref${i}]`;
    return [heading("Citation-heavy paper"), "Stable unaffected paragraph for layout sampling.", marker,
      repeat(`A cited claim ${cite("{i}")} follows. `, 500)].join("\n\n");
  }
  if (name === "hundreds-equations") {
    const equation = i => format === "latex"
      ? `\\begin{equation}x_${i}=y_${i}+1\\label{eq:perf-${i}}\\end{equation}`
      : format === "typst" ? `$ x_${i} = y_${i} + 1 $`
        : `$$\nx_${i} = y_${i} + 1\n$$`;
    return [heading("Equation-heavy paper"), "Stable unaffected paragraph for layout sampling.", marker,
      Array.from({ length: 300 }, (_, i) => `${equation(i + 1)}\n\nEquation ${i + 1} is followed by explanatory prose.`).join("\n\n")].join("\n\n");
  }
  throw new Error(`Unknown workload: ${name}`);
}

function sourceFor(format, body) {
  if (format === "latex") return `\\documentclass{article}\n\\title{Performance fixture}\n\\begin{document}\n${body}\n\\end{document}`;
  if (format === "typst") return `#set document(title: "Performance fixture")\n\n${body}\n`;
  if (format === "quarto") return `---\ntitle: Performance fixture\nformat: html\n---\n\n${body}\n`;
  return `---\ntitle: Performance fixture\n---\n\n${body}\n`;
}

function percentile(values, fraction) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  return Number(ordered[Math.min(ordered.length - 1, Math.ceil(fraction * ordered.length) - 1)].toFixed(3));
}

function summarize(values) {
  return { count: values.length, medianMs: percentile(values, 0.5), p95Ms: percentile(values, 0.95), maxMs: values.length ? Number(Math.max(...values).toFixed(3)) : null };
}

function timed(promise, timeoutMs, phase) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`TIMEOUT after ${timeoutMs}ms during ${phase}`)), timeoutMs); }),
  ]).finally(() => clearTimeout(timer));
}

async function installCapture(page) {
  await page.evaluate(() => {
    const pm = document.querySelector(".pm-paper")?.pmEditor;
    if (!pm) throw new Error("No mounted ProseMirror editor");
    window.__pmPerfCapture?.stop?.();
    const samples = { syncMs: [], inputToPaintMs: [], keyTaskMs: [], pendingInputAt: null };
    let taskTimingActive = false;
    let keyTaskPending = 0;
    const pendingKeyDown = [];
    const keyTaskWaiters = [];
    const channel = new MessageChannel();
    const settleKeyTaskWaiters = () => {
      if (keyTaskPending || pendingKeyDown.length) return;
      for (const resolve of keyTaskWaiters.splice(0)) resolve();
    };
    channel.port1.onmessage = event => {
      samples.keyTaskMs.push(performance.now() - event.data);
      keyTaskPending--;
      settleKeyTaskWaiters();
    };
    const keydown = event => {
      if (!taskTimingActive || event.key.length !== 1 || event.altKey || event.ctrlKey || event.metaKey) return;
      pendingKeyDown.push(performance.now());
    };
    const input = event => {
      if (!taskTimingActive || !/^insertText/.test(event.inputType || "")) return;
      const started = pendingKeyDown.shift();
      if (started == null) return;
      keyTaskPending++;
      channel.port2.postMessage(started);
    };
    const beforeInput = () => { samples.pendingInputAt = performance.now(); };
    document.addEventListener("keydown", keydown, true);
    document.addEventListener("input", input, true);
    document.addEventListener("beforeinput", beforeInput, true);
    const dispatch = pm.dispatch.bind(pm);
    pm.dispatch = transaction => {
      if (!transaction.docChanged) return dispatch(transaction);
      const start = performance.now();
      const value = dispatch(transaction);
      samples.syncMs.push(performance.now() - start);
      if (samples.pendingInputAt != null) {
        const began = samples.pendingInputAt;
        samples.pendingInputAt = null;
        requestAnimationFrame(() => requestAnimationFrame(() => samples.inputToPaintMs.push(performance.now() - began)));
      }
      return value;
    };
    window.__pmPerfCapture = {
      reset() { samples.syncMs.length = 0; samples.inputToPaintMs.length = 0; samples.keyTaskMs.length = 0; samples.pendingInputAt = null; },
      beginKeyTask() { taskTimingActive = true; pendingKeyDown.length = 0; },
      flushKeyTask() {
        if (pendingKeyDown.length) throw new Error("Missing input event after keydown");
        if (!keyTaskPending) return Promise.resolve();
        return new Promise(resolve => keyTaskWaiters.push(resolve));
      },
      endKeyTask() { taskTimingActive = false; pendingKeyDown.length = 0; settleKeyTaskWaiters(); },
      read() { return { syncMs: [...samples.syncMs], inputToPaintMs: [...samples.inputToPaintMs], keyTaskMs: [...samples.keyTaskMs] }; },
      stop() {
        taskTimingActive = false;
        document.removeEventListener("keydown", keydown, true);
        document.removeEventListener("input", input, true);
        document.removeEventListener("beforeinput", beforeInput, true);
        pm.dispatch = dispatch;
        channel.port1.close();
        channel.port2.close();
        settleKeyTaskWaiters();
      },
    };
  });
}

async function memory(page) {
  return page.evaluate(() => {
    const value = performance.memory;
    return value ? { usedJSHeapSize: value.usedJSHeapSize, totalJSHeapSize: value.totalJSHeapSize, jsHeapSizeLimit: value.jsHeapSizeLimit } : null;
  });
}

async function startMemoryProbe(page) {
  await page.evaluate(() => {
    window.__pmMemoryProbe?.stop?.();
    const samples = [];
    const sample = () => {
      const value = performance.memory;
      if (value) samples.push(value.usedJSHeapSize);
    };
    sample();
    const timer = setInterval(sample, 25);
    window.__pmMemoryProbe = { stop() { clearInterval(timer); sample(); return samples.length ? Math.max(...samples) : null; } };
  });
}

async function startLayoutProbe(page) {
  await page.evaluate(() => {
    const scroller = document.querySelector(".pm-app-scroll");
    const target = document.querySelector(".ProseMirror p");
    if (!scroller || !target) { window.__pmLayoutProbe = null; return; }
    const snapshot = () => {
      const outer = scroller.getBoundingClientRect(), inner = target.getBoundingClientRect();
      return { x: outer.x, y: outer.y, width: outer.width, height: outer.height, scrollTop: scroller.scrollTop, targetY: inner.y, targetHeight: inner.height };
    };
    const start = snapshot();
    const frames = [];
    let running = true;
    const sample = () => {
      if (!running) return;
      frames.push(snapshot());
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    window.__pmLayoutProbe = {
      stop() {
        running = false;
        const max = key => frames.reduce((value, frame) => Math.max(value, Math.abs(frame[key] - start[key])), 0);
        const result = { frames: frames.length, maxDeltaCssPx: { x: max("x"), y: max("y"), width: max("width"), height: max("height"), scrollTop: max("scrollTop"), targetY: max("targetY"), targetHeight: max("targetHeight") } };
        window.__pmLayoutProbe = null;
        return result;
      },
    };
  });
}

async function stopLayoutProbe(page) {
  return page.evaluate(() => window.__pmLayoutProbe?.stop() || null);
}

async function sampleSessionRetention(page, operation) {
  return page.evaluate(operation => {
    const pm = document.querySelector(".pm-paper").pmEditor;
    const history = pm.state.plugins.map(plugin => plugin.getState(pm.state)).find(value => value?.done && value?.undone && Number.isInteger(value.done.eventCount));
    return { operation, heap: performance.memory?.usedJSHeapSize ?? null, domNodes: document.querySelectorAll("*").length,
      history: history ? { undo: history.done.eventCount, redo: history.undone.eventCount } : null };
  }, operation);
}

/** Run the section 8 performance corpus in the existing browser entry harness. */
export async function checkPerformance(page, {
  formats = FORMATS,
  workloads = WORKLOADS,
  timeoutMs = 120000,
  warmTrials = 5,
  keystrokesPerTrial = 20,
  pasteChars = 16000,
  remoteBurstCount = 20,
} = {}) {
  const corpus = formats.flatMap(format => workloads.map(workload => {
    const source = sourceFor(format, bodyFor(workload, format));
    return { format, workload, source, sourceSha256: sourceDigest(source) };
  }));
  const metadata = await runMetadata(page, "prosemirror-section-8", {
    formats, workloads, timeoutMs, warmTrials, keystrokesPerTrial, pasteChars, remoteBurstCount,
  }, corpus);
  console.log(`PM_PERF_META ${JSON.stringify(metadata)}`);
  const report = { benchmark: "prosemirror-section-8", startedAt: new Date().toISOString(), targets: { syncMedianMs: 8, syncP95Ms: 16, inputToPaintP95Ms: 50 },
    keyTaskLatencyUpperBound: "keydown capture through input handling and a following MessageChannel task; includes event-loop queue delay and is not pure handler time or paint latency",
    records: [] };
  for (const { format, workload, source, sourceSha256 } of corpus) {
    const record = { format, workload, sourceChars: source.length, sourceSha256, status: "ok", warmTrials: [], paste: null, remoteBurst: null, layout: null };
    report.records.push(record);
    let phase = "cold-mount";
    const bounded = (operation, label = phase, limit = timeoutMs) => timed(Promise.resolve().then(operation), limit, label);
    try {
      const beforeMemory = await memory(page);
      await bounded(() => startMemoryProbe(page), "memory-probe-start");
      const coldMountMs = await bounded(() => page.evaluate(async ({ format, source, timeoutMs }) => {
        const start = performance.now();
        await window.mountCustomPaper(format, source);
        const deadline = start + timeoutMs;
        while (!document.querySelector(".pm-paper")?.pmEditor) {
          if (performance.now() > deadline) throw new Error(`Timed out waiting for ProseMirror ${format} editor mount`);
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        return performance.now() - start;
      }, { format, source, timeoutMs }), phase);
      record.coldMountMs = Number(coldMountMs.toFixed(3));
      record.memoryBefore = beforeMemory;
      record.memoryAfterMount = await memory(page);
      await bounded(() => installCapture(page), "capture-install");

      phase = "warm-typing";
      await bounded(async () => {
        const sync = [], paint = [], keyTask = [];
        for (let trial = 0; trial < warmTrials; trial++) {
          await bounded(() => page.evaluate(() => window.__pmPerfCapture.reset()), "warm-reset");
          const began = performance.now();
          const ready = await bounded(() => page.evaluate(() => {
            const pm = document.querySelector(".pm-paper")?.pmEditor;
            if (!pm || !window.caretAt("PERFEDITTARGET")) return false;
            pm.dispatch(pm.state.tr.setSelection(pm.state.selection.constructor.near(pm.state.doc.resolve(pm.state.selection.head + "PERFEDITTARGET".length))));
            pm.focus();
            return true;
          }), "warm-selection");
          if (!ready) throw new Error("Warm typing target is not editable");
          if (trial === 0) await startLayoutProbe(page);
          await bounded(() => page.evaluate(() => window.__pmPerfCapture.beginKeyTask()), "key-task-start");
          await bounded(() => page.keyboard.type("x".repeat(keystrokesPerTrial), { delay: 0 }), "warm-key-input", 30000);
          await bounded(() => page.evaluate(() => window.__pmPerfCapture.flushKeyTask()), "key-task-drain");
          await bounded(() => page.evaluate(() => window.__pmPerfCapture.endKeyTask()), "key-task-stop");
          await bounded(() => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))), "warm-paint");
          const elapsedMs = performance.now() - began;
          const metrics = await page.evaluate(() => window.__pmPerfCapture.read());
          if ([metrics.syncMs, metrics.inputToPaintMs, metrics.keyTaskMs].some(series => series.length !== keystrokesPerTrial)) {
            throw new Error("Warm typing needs one dispatch, paint and key-task sample per keystroke");
          }
          sync.push(...metrics.syncMs);
          paint.push(...metrics.inputToPaintMs);
          keyTask.push(...metrics.keyTaskMs);
          record.warmTrials.push({ trial: trial + 1, wallMs: Number(elapsedMs.toFixed(3)), transactions: metrics.syncMs.length,
            sync: summarize(metrics.syncMs), inputToPaint: summarize(metrics.inputToPaintMs), keyTaskLatencyUpperBound: summarize(metrics.keyTaskMs) });
          if (trial === 0) {
            await bounded(() => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 350))))), "layout-frames");
            record.layout = await stopLayoutProbe(page);
          }
        }
        const expectedWarm = source.replace("PERFEDITTARGET", `PERFEDITTARGET${"x".repeat(keystrokesPerTrial * warmTrials)}`);
        const afterWarm = await page.evaluate(() => window.currentText());
        if (afterWarm !== expectedWarm) throw new Error("Warm typing changed unexpected native source");
        if (!sync.length || !paint.length) throw new Error("Warm typing produced no synchronous transaction or input-to-paint timings");
        record.warmAggregate = { synchronousTransactionMs: summarize(sync), inputToPaintApproximationMs: summarize(paint),
          keyTaskLatencyUpperBoundMs: summarize(keyTask), memoryAfterTyping: await memory(page) };
      }, phase);

      phase = "large-paste";
      await bounded(async () => {
        const pastePayload = ` pasted-${"word ".repeat(Math.ceil(pasteChars / 5))}`.slice(0, pasteChars);
        await bounded(() => page.evaluate(value => navigator.clipboard.writeText(value), pastePayload), "paste-clipboard");
        await bounded(() => page.evaluate(() => window.__pmPerfCapture.reset()), "paste-reset");
        const pasteStart = performance.now();
        await bounded(() => page.keyboard.press("Control+v"), "paste-input", 60000);
        await bounded(() => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))), "paste-paint");
        const pasteMetrics = await bounded(() => page.evaluate(() => window.__pmPerfCapture.read()), "paste-metrics");
        record.paste = { payloadChars: pastePayload.length, wallMs: Number((performance.now() - pasteStart).toFixed(3)), sync: summarize(pasteMetrics.syncMs), inputToPaint: summarize(pasteMetrics.inputToPaintMs) };
        const expectedPaste = source.replace("PERFEDITTARGET", `PERFEDITTARGET${"x".repeat(keystrokesPerTrial)}${pastePayload}${"x".repeat(keystrokesPerTrial * (warmTrials - 1))}`);
        if (await page.evaluate(() => window.currentText()) !== expectedPaste) throw new Error("Large paste changed unexpected native source");
        if (!pasteMetrics.syncMs.length) throw new Error("Paste produced no synchronous transaction timing");
      }, phase);

      phase = "remote-burst";
      await bounded(async () => {
        const remoteSource = await bounded(() => page.evaluate(() => window.currentText()), "remote-source");
        await bounded(() => page.evaluate(() => window.__pmPerfCapture.reset()), "remote-reset");
        const remoteStart = performance.now();
        await bounded(() => page.evaluate(count => {
          const anchor = window.currentText().indexOf("PERFEDITTARGET") + 1;
          for (let index = 0; index < count; index++) window.remoteInsert(`R${index} `, anchor);
        }, remoteBurstCount), "remote-apply", 60000);
        await bounded(() => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))), "remote-paint");
        const remoteMetrics = await bounded(() => page.evaluate(() => window.__pmPerfCapture.read()), "remote-metrics");
        const remoteAfter = await bounded(() => page.evaluate(() => window.currentText()), "remote-source-after");
        record.remoteBurst = { operations: remoteBurstCount, wallMs: Number((performance.now() - remoteStart).toFixed(3)), sourceCharsBefore: remoteSource.length, sourceCharsAfter: remoteAfter.length, sync: summarize(remoteMetrics.syncMs), inputToPaint: summarize(remoteMetrics.inputToPaintMs) };
        let expectedRemote = remoteSource;
        const remoteAnchor = expectedRemote.indexOf("PERFEDITTARGET") + 1;
        for (let index = 0; index < remoteBurstCount; index++) {
          expectedRemote = expectedRemote.slice(0, remoteAnchor) + `R${index} ` + expectedRemote.slice(remoteAnchor);
        }
        if (remoteAfter !== expectedRemote) throw new Error("Remote burst changed unexpected native source");
        record.memoryAfterBurst = await memory(page);
        await bounded(() => page.evaluate(() => window.__pmPerfCapture.stop()), "capture-stop");
        record.peakJSHeapSize = await page.evaluate(() => window.__pmMemoryProbe?.stop() ?? null);
      }, phase);
    } catch (error) {
      record.status = /timeout/i.test(String(error?.message || error)) ? "timeout" : "failed";
      record.failedPhase = phase;
      record.error = String(error?.message || error);
      // A timed-out browser evaluation may still occupy the renderer. Reload to
      // cancel it before attempting the next bounded workload.
      try { await page.goto(page.url(), { waitUntil: "load", timeout: Math.min(timeoutMs, 30000) }); } catch {}
    }
    console.log(`PM_PERF ${JSON.stringify(record)}`);
  }
  report.finishedAt = new Date().toISOString();
  console.log(`PM_PERF_REPORT ${JSON.stringify(report)}`);
  return report;
}

/**
 * Exercise repeated independent edits, history replay, exact native-source
 * fidelity, and observable history/heap retention on a long document.
 */
export async function checkLongSession(page, {
  formats = FORMATS,
  operations = 48,
  timeoutMs = 120000,
} = {}) {
  const corpus = formats.map(format => {
    const heading = format === "latex" ? "\\section{Long-session reliability}"
      : format === "typst" ? "= Long-session reliability" : "# Long-session reliability";
    const paragraphs = [heading, "Stable unaffected paragraph for exact-source drift checks.",
      ...Array.from({ length: Math.max(1531, operations) }, (_, index) => `Chapter line ${index + 1}: a separate paragraph retains a unique editing target during the session.`)];
    const source = sourceFor(format, paragraphs.join("\n\n"));
    return { format, source, sourceSha256: sourceDigest(source) };
  });
  const metadata = await runMetadata(page, "prosemirror-long-session", {
    formats, operations, effectiveParagraphs: Math.max(1531, operations), timeoutMs,
  }, corpus.map(record => ({ ...record, workload: "long-chapter-paragraphs" })));
  console.log(`PM_PERF_META ${JSON.stringify(metadata)}`);
  const report = { benchmark: "prosemirror-long-session", startedAt: new Date().toISOString(), operations, workload: "long-chapter-paragraphs", records: [] };
  for (const { format, source, sourceSha256 } of corpus) {
    const record = { format, sourceChars: source.length, sourceSha256, status: "ok", phases: {}, history: [], retention: [] };
    report.records.push(record);
    let phase = "mount", operation = null;
    const bounded = (promise, phase) => timed(Promise.resolve().then(() => promise), timeoutMs, `${format}/${phase}`);
    const currentSource = () => bounded(page.evaluate(() => window.currentText()), `${phase}-read-source`);
    const mismatchDetails = (wanted, actual, context) => {
      let offset = 0;
      while (offset < Math.min(actual.length, wanted.length) && actual[offset] === wanted[offset]) offset++;
      return `${phase} operation ${operation ?? "n/a"} ${context}: source mismatch at offset ${offset}; expected ${wanted.length} chars, got ${actual.length}; expected …${wanted.slice(Math.max(0, offset - 35), offset + 65)}…; actual …${actual.slice(Math.max(0, offset - 35), offset + 65)}…`;
    };
    const assertSource = async (wanted, context) => {
      const actual = await currentSource();
      if (actual === wanted) return;
      throw new Error(mismatchDetails(wanted, actual, context));
    };
    try {
      const mountStart = performance.now();
      await bounded(page.evaluate(async ({ format, source }) => {
        await window.mountCustomPaper(format, source);
        const start = performance.now();
        while (!document.querySelector(".pm-paper")?.pmEditor) {
          if (performance.now() - start > 30000) throw new Error("editor mount timed out");
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
      }, { format, source }), "mount");
      record.phases.mountMs = Number((performance.now() - mountStart).toFixed(3));
      await installCapture(page);
      await startMemoryProbe(page);
      record.retention.push(await sampleSessionRetention(page, 0));

      const edits = [];
      const fullSnapshots = [source];
      const cumulativeChars = [0];
      const makeState = (completed, partialChars = 0) => {
        const base = fullSnapshots[completed];
        if (!partialChars) return base;
        const edit = edits[completed];
        return base.replace(edit.needle, edit.needle + edit.token.slice(0, partialChars));
      };
      const decodeState = actual => {
        const insertedChars = actual.length - source.length;
        let completed = cumulativeChars.length - 1;
        while (completed > 0 && cumulativeChars[completed] > insertedChars) completed--;
        const partialChars = insertedChars - cumulativeChars[completed];
        if (partialChars < 0 || completed === edits.length && partialChars !== 0 ||
            completed < edits.length && partialChars > edits[completed].token.length) return null;
        return actual === makeState(completed, partialChars) ? { completed, partialChars, insertedChars } : null;
      };
      const editStarted = performance.now();
      for (let index = 1; index <= operations; index++) {
        phase = "edit";
        operation = index;
        const needle = `Chapter line ${index}:`;
        const token = ` session-${String(index).padStart(3, "0")}`;
        const before = fullSnapshots.at(-1);
        const count = before.split(needle).length - 1;
        if (count !== 1) throw new Error(`edit operation ${index}: expected one ${JSON.stringify(needle)}, found ${count}`);
        const located = await bounded(page.evaluate(({ needle, offset }) => window.caretAt(needle, offset), { needle, offset: needle.length }), `edit-${index}-caret`);
        if (!located) throw new Error(`edit operation ${index}: caret target is unavailable: ${needle}`);
        const next = before.replace(needle, needle + token);
        await bounded(page.keyboard.type(token, { delay: 0 }), `edit-${index}-input`);
        await assertSource(next, "typing");
        edits.push({ needle, token });
        fullSnapshots.push(next);
        cumulativeChars.push(cumulativeChars.at(-1) + token.length);

        if (index % 12 === 0) {
          phase = "checkpoint-undo";
          await bounded(page.keyboard.press("Control+z"), `checkpoint-${index}-undo`);
          const rolledBack = await currentSource();
          const undoneState = decodeState(rolledBack);
          if (!undoneState || undoneState.insertedChars >= cumulativeChars[index]) {
            throw new Error(mismatchDetails(makeState(index - 1), rolledBack, "checkpoint undo landed outside the saved edit stream"));
          }
          record.history.push({ phase: "checkpoint", direction: "undo", fromChars: cumulativeChars[index], toChars: undoneState.insertedChars,
            completedEdits: undoneState.completed, partialChars: undoneState.partialChars });
          phase = "checkpoint-redo";
          await bounded(page.keyboard.press("Control+Shift+z"), `checkpoint-${index}-redo`);
          await assertSource(next, `checkpoint redo after ${undoneState.insertedChars} retained characters`);
        }
        if (index % 12 === 0 || index === operations) {
          const snapshot = await sampleSessionRetention(page, index);
          if (!Number.isSafeInteger(snapshot.domNodes) || snapshot.domNodes < 1) throw new Error(`edit operation ${index}: invalid DOM-node retention snapshot`);
          if (snapshot.heap != null && (!Number.isFinite(snapshot.heap) || snapshot.heap < 0)) throw new Error(`edit operation ${index}: invalid heap retention snapshot`);
          record.retention.push(snapshot);
        }
      }
      record.phases.editAndCheckMs = Number((performance.now() - editStarted).toFixed(3));
      phase = "final-fidelity";
      operation = operations;
      await assertSource(fullSnapshots.at(-1), "after repeated edits");

      const undoStarted = performance.now();
      let currentChars = cumulativeChars.at(-1);
      while (currentChars > 0) {
        phase = "undo-all";
        operation = `${currentChars}-chars`;
        await bounded(page.keyboard.press("Control+z"), `undo-${currentChars}-chars`);
        const actual = await currentSource();
        const priorState = decodeState(actual);
        if (!priorState || priorState.insertedChars >= currentChars) {
          throw new Error(mismatchDetails(makeState(operations - 1), actual, "undo did not land on an earlier exact partial-token state"));
        }
        record.history.push({ phase: "full-session", direction: "undo", fromChars: currentChars, toChars: priorState.insertedChars,
          completedEdits: priorState.completed, partialChars: priorState.partialChars });
        currentChars = priorState.insertedChars;
      }
      record.phases.undoAllMs = Number((performance.now() - undoStarted).toFixed(3));
      operation = 0;
      await assertSource(source, "after complete undo");
      const afterUndo = await sampleSessionRetention(page, "all-undone");
      record.retention.push(afterUndo);

      const redoStarted = performance.now();
      currentChars = 0;
      while (currentChars < cumulativeChars.at(-1)) {
        phase = "redo-all";
        operation = `${currentChars}-chars`;
        await bounded(page.keyboard.press("Control+Shift+z"), `redo-${currentChars}-chars`);
        const actual = await currentSource();
        const nextState = decodeState(actual);
        if (!nextState || nextState.insertedChars <= currentChars) {
          const nextCompleted = cumulativeChars.findIndex(count => count > currentChars);
          const wanted = nextCompleted < 0 ? fullSnapshots.at(-1) : makeState(nextCompleted);
          throw new Error(mismatchDetails(wanted, actual, "redo did not land on a later exact partial-token state"));
        }
        record.history.push({ phase: "full-session", direction: "redo", fromChars: currentChars, toChars: nextState.insertedChars,
          completedEdits: nextState.completed, partialChars: nextState.partialChars });
        currentChars = nextState.insertedChars;
      }
      record.phases.redoAllMs = Number((performance.now() - redoStarted).toFixed(3));
      operation = operations;
      const expected = fullSnapshots.at(-1);
      await assertSource(expected, "after complete redo");
      const afterRedo = await sampleSessionRetention(page, "all-redone");
      record.retention.push(afterRedo);
      const captured = await page.evaluate(() => window.__pmPerfCapture.read());
      if (!captured.syncMs.length || !captured.inputToPaintMs.length) throw new Error("dispatch capture returned no sync or input-to-paint samples");
      record.phases.dispatchSync = summarize(captured.syncMs);
      record.phases.inputToPaint = summarize(captured.inputToPaintMs);
      record.peakHeapBytes = await page.evaluate(() => window.__pmMemoryProbe?.stop() ?? null);
      await page.evaluate(() => window.__pmPerfCapture.stop());
    } catch (error) {
      record.status = "failed";
      record.failedPhase = phase;
      record.failedOperation = operation;
      record.error = String(error?.message || error);
      try { record.peakHeapBytes = await page.evaluate(() => window.__pmMemoryProbe?.stop() ?? null); } catch {}
      try { await page.evaluate(() => window.__pmPerfCapture?.stop()); } catch {}
    }
    const snapshots = record.retention;
    const heaps = snapshots.map(snapshot => snapshot.heap).filter(Number.isFinite);
    const domCounts = snapshots.map(snapshot => snapshot.domNodes).filter(Number.isSafeInteger);
    record.retentionSummary = {
      samples: snapshots.length,
      peakHeapBytes: heaps.length ? Math.max(...heaps) : null,
      domNodes: domCounts.length ? { first: domCounts[0], last: domCounts.at(-1), peak: Math.max(...domCounts) } : null,
    };
    console.log(`PM_LONG_SESSION ${JSON.stringify(record)}`);
  }
  report.finishedAt = new Date().toISOString();
  console.log(`PM_LONG_SESSION_REPORT ${JSON.stringify(report)}`);
  return report;
}

export function performanceFilters(env = process.env) {
  const parse = (key, supported) => {
    if (!env[key]) return supported;
    const values = env[key].split(",").map(value => value.trim());
    if (values.some(value => !supported.includes(value))) throw new Error(`Unsupported ${key} selection`);
    return values;
  };
  return {
    formats: parse("LIBREPAPER_PM_PERF_FORMATS", FORMATS),
    workloads: parse("LIBREPAPER_PM_PERF_WORKLOADS", WORKLOADS),
    timeoutMs: Math.max(1000, Number(env.LIBREPAPER_PM_PERF_TIMEOUT_MS) || 120000),
    warmTrials: Math.max(1, Number(env.LIBREPAPER_PM_PERF_WARM_TRIALS) || 5),
  };
}

export function longSessionFilters(env = process.env) {
  const formats = env.LIBREPAPER_PM_LONG_SESSION_FORMATS
    ? env.LIBREPAPER_PM_LONG_SESSION_FORMATS.split(",").map(value => value.trim()) : FORMATS;
  if (formats.some(format => !FORMATS.includes(format))) throw new Error("Unsupported LIBREPAPER_PM_LONG_SESSION_FORMATS selection");
  const requestedOperations = env.LIBREPAPER_PM_LONG_SESSION_OPERATIONS;
  const operations = requestedOperations == null || requestedOperations === "" ? 48 : Number(requestedOperations);
  if (!Number.isSafeInteger(operations) || operations < 1) throw new Error("LIBREPAPER_PM_LONG_SESSION_OPERATIONS must be a positive integer");
  return { formats, operations,
    timeoutMs: Math.max(1000, Number(env.LIBREPAPER_PM_PERF_TIMEOUT_MS) || 120000) };
}
