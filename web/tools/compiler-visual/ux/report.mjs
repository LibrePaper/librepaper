// From web/, run node tools/compiler-visual/ux/report.mjs audit.jsonl [retry.jsonl ...] > audit.html
import { readFileSync } from "node:fs";
import scenarios from "./scenarios.mjs";

const latest = new Map();
for (const file of process.argv.slice(2)) {
  for (const [i, line] of readFileSync(file, "utf8").split("\n").entries()) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (!row.id || !row.format || !row.status) throw Error(`Missing case fields at ${file}:${i + 1}`);
    latest.set(JSON.stringify([row.format, row.id]), row);
  }
}
if (!latest.size) throw Error("Provide at least one UX audit JSONL file");

// This function is embedded verbatim in the offline report. All audit content
// enters the DOM through text nodes, including HTML fixtures and error messages.
function report(rows, descriptions) {
  const tasksById = new Map(descriptions);
  const $ = id => document.getElementById(id);
  const el = (parent, tag, text) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    parent.append(node);
    return node;
  };
  const names = new Map(Object.entries({ markdown: "Markdown", quarto: "Quarto", typst: "Typst", latex: "LaTeX", html: "HTML" }));
  for (const row of rows) if (!names.has(row.format)) names.set(row.format, row.format);
  const isWorkflow = id => id.startsWith("workflow-") || id.startsWith("journey-");
  const workflowAudit = rows.some(r => isWorkflow(r.id));
  const formats = [...names.keys()].filter(f => workflowAudit || rows.some(r => r.format === f));
  const title = id => tasksById.get(id)?.title ?? (isWorkflow(id) ?
    id.replace(/^(workflow|journey)-(?:\d+-)?/, "").replaceAll("-", " ").replace(/^./, letter => letter.toUpperCase()) : id);
  const labels = {
    pass: "Passed", setup: "Setup failed", action: "Action failed", unchanged: "Unchanged",
    changed: "Source differed", visual: "Visual check", error: "Page error", verify: "Check failed",
    unsupported: "Unsupported",
  };
  function result(r) {
    if (r.status === "pass" || r.status === "unsupported") return r.status;
    if (r.phase === "setup" || r.phase === "action") return r.phase;
    if (/^Source unchanged/i.test(r.error)) return "unchanged";
    if (/^Unexpected saved source/i.test(r.error)) return "changed";
    if (r.errors?.length) return "error";
    return r.phase === "verify" && typeof r.actual === "string" ? "visual" : "verify";
  }
  const groups = new Map();
  for (const r of rows) {
    r.outcome = result(r);
    const group = isWorkflow(r.id) ? (r.id.startsWith("workflow-") ? "Workflows" : "Editing journeys") : r.group || "Other";
    if (!groups.has(group)) groups.set(group, new Map());
    const tasks = groups.get(group);
    const task = r.id;
    if (!tasks.has(task)) tasks.set(task, new Map());
    tasks.get(task).set(r.format, r);
  }
  const count = (list, outcome) => list.filter(r => r.outcome === outcome).length;
  const failed = r => r.outcome !== "pass" && r.outcome !== "unsupported";
  const totals = list => count(list, "pass") + " passed · " +
    list.filter(failed).length + " failed · " + count(list, "unsupported") + " unsupported";
  $("summary").textContent = totals(rows);
  const auditGroups = workflowAudit ? ["Workflows", "Editing journeys"] : [];
  const orderedGroups = new Map([
    ...auditGroups.filter(group => groups.has(group)).map(group => [group, groups.get(group)]),
    ...[...groups].filter(([group]) => !auditGroups.includes(group)),
  ]);
  for (const f of formats) {
    const list = rows.filter(r => r.format === f);
    const box = el($("formats"), "div");
    el(box, "strong", names.get(f));
    el(box, "span", totals(list));
    const runs = list.length - count(list, "unsupported");
    if (runs) {
      const meter = el(box, "meter");
      meter.max = runs;
      meter.value = count(list, "pass");
      meter.setAttribute("aria-label", names.get(f) + " cases passed");
    }
    el($("headers"), "th", names.get(f)).scope = "col";
  }
  for (const [code, label] of Object.entries(labels)) {
    const n = rows.filter(r => r.outcome === code).length;
    if (n) $("status").add(new Option(label + " (" + n + ")", code));
  }

  function render() {
    const term = $("query").value.trim().toLowerCase();
    const status = $("status").value;
    $("matrix").replaceChildren();
    let shown = 0;
    for (const [group, tasks] of orderedGroups) {
      let heading;
      const cases = auditGroups.includes(group) ? [...tasks].sort(([a], [b]) => a.localeCompare(b)) : tasks;
      for (const [task, list] of cases) {
        const info = tasksById.get(task);
        const visible = formats.map(f => {
          const r = list.get(f);
          if (!r || (status === "failed" ? !failed(r) : status && r.outcome !== status)) return null;
          return [group, r.id, title(task), info?.steps, f, labels[r.outcome], r.unsupported, r.error, r.source].join(" ").toLowerCase().includes(term) ? r : null;
        });
        if (!visible.some(Boolean)) continue;
        if (!heading) {
          heading = el(el($("matrix"), "tr"), "th", group);
          heading.className = "group";
          heading.colSpan = 1 + formats.length;
        }
        const tr = el($("matrix"), "tr");
        const name = el(tr, "th", title(task));
        name.scope = "row";
        if (info || isWorkflow(task)) el(name, "code", task);
        for (const [i, r] of visible.entries()) {
          const cell = el(tr, "td");
          if (!r) {
            cell.textContent = list.has(formats[i]) ? "Filtered" : "Missing";
            continue;
          }
          shown++;
          const button = el(cell, "button", labels[r.outcome] + (r.adaptation ? " †" : ""));
          button.className = r.outcome;
          button.setAttribute("aria-label", [names.get(r.format), title(r.id), labels[r.outcome]].join(", "));
          button.onclick = () => inspect(r);
        }
      }
    }
    $("shown").textContent = shown + " of " + rows.length + " cases shown";
  }

  function inspect(r) {
    const body = $("details");
    body.replaceChildren();
    const info = tasksById.get(r.id);
    $("case").textContent = names.get(r.format) + " · " + (title(r.id));
    el(body, "code", r.id);
    if (r.outcome === "unsupported") {
      el(body, "h3", "Unsupported");
      el(body, "p", r.unsupported);
      $("dialog").showModal();
      $("dialog").scrollTop = 0;
      return;
    }
    if (info) {
      el(body, "h3", "Try it in Visual");
      el(body, "p", r.adaptation ?? info.steps);
    }
    if (Array.isArray(r.steps) && r.steps.length) {
      el(body, "h3", "Recorded steps");
      const list = el(body, "ol");
      const actions = new Map([
        ["select", "Select text (context, anchor, focus, occurrence)"],
        ["type", "Type text"],
        ["key", "Press key"],
        ["button", "Click toolbar button"],
        ["heading", "Set block style"],
        ["overlay", "Edit source overlay (index, before, after)"],
        ["paragraph", "Check paragraph (exact text, present)"],
        ["wait", "Wait (ms)"],
      ]);
      for (const [action, ...args] of r.steps) {
        const item = el(list, "li", actions.get(action) ?? action);
        el(item, "code", args.map(arg => JSON.stringify(arg)).join(", "));
      }
    }
    const time = n => Number.isFinite(n) ? n + " ms" : "—";
    el(body, "p", [labels[r.outcome], "Total " + time(r.ms), "Setup " + time(r.setupMs), "Action " + time(r.actionMs)].join(" · "));
    for (const error of [r.error, ...(r.errors || [])]) if (error) el(body, "pre", error).className = "problem";
    const panel = (parent, name, value) => {
      const box = el(parent, "div");
      el(box, "h3", name);
      return el(box, "pre", value ?? "Unavailable");
    };
    const pair = el(body, "section");
    const expected = panel(pair, "Expected source or rule", r.expected);
    const actual = panel(pair, "Saved source", r.actual);
    // Highlight the span between the shared prefix and suffix, keeping all
    // surrounding content and all whitespace available for inspection.
    if (typeof r.expected === "string" && typeof r.actual === "string" && r.expected !== r.actual &&
        !/^\s*(?:\/|function\b|[^\n]*=>)/.test(r.expected)) {
      const a = Array.from(r.expected), b = Array.from(r.actual);
      let i = 0, j = 0;
      while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
      while (i + j < Math.min(a.length, b.length) && a.at(-1-j) === b.at(-1-j)) j++;
      for (const [pre, text] of [[expected, a], [actual, b]]) {
        pre.textContent = text.slice(0, i).join("");
        el(pre, "mark", text.slice(i, text.length - j).join("").replace(/\n/g, "↵\n").replace(/ /g, "·") || "∅");
        pre.append(text.slice(text.length - j).join(""));
      }
      el(body, "small", "Highlighted range spans the first through last difference. · space, ↵ newline, ∅ empty.");
    }
    panel(body, "Original source", r.source);
    const panes = el(body, "section");
    panel(panes, "Visual text", r.visual);
    panel(panes, "Preview text", r.preview);
    panel(body, "Caret at capture", r.caret ? JSON.stringify(r.caret, null, 2) : null);
    $("dialog").showModal();
    $("dialog").scrollTop = 0;
  }
  $("query").oninput = $("status").onchange = render;
  render();
}

console.log(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>LibrePaper · Visual editing audit</title>
<style>
*{box-sizing:border-box}body{margin:0 auto;max-width:1250px;padding:3vw;color:#182e40;background:#f6f8fa;font:15px/1.5 system-ui,sans-serif}
h1,h2,h3,p{margin:.4rem 0}h1{font-size:clamp(24px,4vw,39px);letter-spacing:-.035em}
small,.group,h3{letter-spacing:.07em;font-size:12px;text-transform:uppercase;color:#496176}
#formats,section{display:grid;gap:12px;margin:1rem 0;grid-template-columns:repeat(auto-fit,minmax(156px,1fr))}
#formats div,dialog,.scroll{background:white;border:1px solid #dbe4eb;border-radius:12px}
#formats div{padding:14px}span,meter{display:block;color:#496176;width:100%;font-size:14px}meter{margin-top:8px;accent-color:#007a63}
nav,header{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin:18px 0}
input,select,button{font:inherit;border:1px solid #c9d4df;border-radius:7px;background:white;padding:8px 12px;color:inherit}
button,select{cursor:pointer}button:hover{outline:2px solid currentColor}input{flex:1;min-width:140px}
.scroll{overflow:auto;max-height:75vh}table{width:100%;border-spacing:0;font-size:14px}
code{display:block;font-size:12px;font-weight:400;color:#496176}
th,td{padding:8px;border-bottom:1px solid #ebeff2}th{text-align:left;overflow-wrap:anywhere}
thead th{position:sticky;top:0;background:#1e3850;color:white;text-align:center}
thead th:first-child{text-align:left}.group{background:#e4ebf2}td{color:#8797a5;text-align:center}td button{border:0;width:100%;white-space:nowrap;padding:6px 8px;background:#fff0cf;color:#805111}
.pass{background:#ddf4eb;color:#145d46}.changed,.error,.problem{background:#fce3e0;color:#942c28}.setup,.unsupported{background:#ebeff3;color:#40566a}
dialog{width:min(94vw,1050px);color:inherit;padding:1.3rem}dialog::backdrop{background:#10253788}
header{justify-content:space-between;position:sticky;top:-1.3rem;background:white;padding:10px 0;margin:0}
h2{overflow-wrap:anywhere;font-size:18px}section{grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr))}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f1f5f8;padding:12px;font:14px/1.5 monospace;margin:.3rem 0}
mark{background:#ffdb95}details{margin:1.2rem 0}summary{cursor:pointer}
</style>
<small>LibrePaper / Visual mode</small><h1>Editing interactions</h1>
<p id="summary"></p><div id="formats"></div>
<p>Select a result to inspect the source, rendered text and caret. † marks a format-specific variation explained in the details. “Missing” means the report has no result for that cell. “Unsupported” opens the reason the fixture could not run. “Source differed” means the saved text missed the expectation. Inspect it for equivalent formatting before diagnosing an incorrect edit. Passing covers each case’s assertions. Captured text and caret are diagnostic snapshots.</p>
<nav><input type="search" id="query" placeholder="Search interactions, formats, source or errors" aria-label="Search cases">
<select id="status" aria-label="Filter outcomes"><option value="">All results</option><option value="failed">Failures only</option></select>
<span id="shown" role="status"></span></nav>
<div class="scroll"><table aria-label="Visual interaction results"><thead><tr id="headers"><th scope="col">Interaction</th></tr></thead><tbody id="matrix"></tbody></table></div>
<details><summary>Generate this report</summary><p>From web/ with the experimental app built and the browser test environment configured, run</p>
<pre>node tools/compiler-visual/ux/run.mjs &gt; audit.jsonl
node tools/compiler-visual/ux/report.mjs audit.jsonl &gt; audit.html</pre>
<p>Append retry JSONL files after audit.jsonl to keep the last result per format and case ID.</p></details>
<dialog id="dialog" aria-labelledby="case"><header><h2 id="case"></h2><form method="dialog"><button>Close</button></form></header><div id="details"></div></dialog>
<script>
(${report.toString()})(...${JSON.stringify([[...latest.values()], [...scenarios]]).replaceAll("<", "\\u003c")});
</script></html>`);
