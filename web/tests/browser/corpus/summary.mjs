import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const number = (value, digits = 1) => Number.isFinite(value) ? value.toFixed(digits) : '—';
function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (p === .5 && sorted.length && sorted.length % 2 === 0) return (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  return sorted.length ? sorted[Math.ceil(p * sorted.length) - 1] : undefined;
}
function table(headers, rows) {
  return [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map(row => `| ${row.map(value => String(value ?? '—').replaceAll('|', '\\|').replaceAll('\n', ' ')).join(' | ')} |`)].join('\n');
}
const median = values => number(percentile(values, .5), 3);
const pair = (values, factor = 1) => `${number(percentile(values, .5) / factor)} / ${number(percentile(values, .95) / factor)}`;

export function writeReport(rows, out) {
  const formats = [...new Set(rows.map(row => row.format ?? 'unknown'))].sort();
  const lines = ['# Corpus summary', '', `Total examples **${rows.length}**`, '',
    '> Triage signals guide investigation and do not establish a renderer bug. Incomplete examples are excluded from ranking.', ''];
  for (const format of formats) {
    const group = rows.filter(row => (row.format ?? 'unknown') === format);
    const comparable = group.filter(row => Number.isFinite(row.comparison?.recall) && ["ok", "degraded"].includes(row.preview?.status));
    lines.push(`## ${format}`, '', '### Visual edit fidelity', '', table(['Documents', 'Docs probed', 'Zero fields', 'Median editable characters (% of source)', 'Exact', 'Refused', 'Inexact', 'Restored'], [[
      group.length, group.filter(row => row.source?.edits > 0).length,
      group.filter(row => row.source?.fields === 0).length, number(percentile(group.map(row => 100 * row.source?.editableChars / row.source?.sourceChars), .5)),
      ...['exact', 'refused', 'inexact', 'restored'].map(key => group.reduce((sum, row) => sum + (row.source?.[key] ?? 0), 0)),
    ]]), '');
    const html = group.filter(row => row.preview);
    if (html.length) {
      lines.push('### Visual edit fidelity', '', table(['Exact insertion and restoration', 'Mismatch', 'No prose selection', 'Visual errors', 'Median editable characters (% of source)'], [[
        html.filter(row => row.visual?.editStatus === 'ok').length,
        html.filter(row => row.visual?.editStatus?.endsWith('mismatch')).length,
        html.filter(row => row.visual?.editStatus === 'no-prose-selection').length,
        html.filter(row => row.visual?.error).length,
        number(percentile(html.map(row => 100 * row.visual?.editableChars / row.visual?.sourceChars), .5)),
      ]]), '');
      lines.push('### HTML', '', table(['HTML returned', 'Empty bodies', 'OK', 'Degraded', 'Missing input', 'Dependency', 'Unavailable', 'Preview errors', 'Row errors'], [[
        group.filter(row => row.preview?.hasHtml).length, group.filter(row => row.preview?.empty).length,
        ...['ok', 'degraded', 'missing-input', 'dependency', 'unavailable', 'error'].map(status => group.filter(row => row.preview?.status === status).length),
        group.filter(row => row.error).length,
      ]]), '');
    }
    lines.push('### Performance', '', table(['Parse median/p95 ms', 'Open median/p95 ms', 'Typing median/p95 ms', 'Preview median/p95 ms', 'Heap median/p95 MiB'], [[
      pair(group.map(row => row.source?.parseMs)), pair(group.map(row => row.visual?.openMs)), pair(group.map(row => row.visual?.typingMs)),
      pair(group.map(row => row.preview?.ms)), pair(group.map(row => row.visual?.heapBytes), 1024 * 1024),
    ]]), '');
    const failures = group.filter(r => r.error || r.source?.error || r.visual?.error || r.comparison?.error || r.visual?.editStatus?.endsWith("mismatch") || r.source?.inexact || r.source?.restored !== r.source?.exact);
    if (failures.length) lines.push('### Cases needing review', '', ...failures.map(r => `- ${r.path} — ${r.error || r.source?.error || r.visual?.error || r.comparison?.error || r.visual?.editStatus || 'Check edits'}`), '');
    if (html.length) {
      const names = Object.keys(comparable[0]?.comparison?.counts?.visual || {});
      lines.push('### Convergence', '',
        `Cases with preview text and no identified missing inputs or dependencies total ${comparable.length}. Median recall ${median(comparable.map(r => r.comparison.recall))}, median precision ${median(comparable.map(r => r.comparison.precision))}.`, '',
        table(['Element', 'Visual', 'Preview', 'Documents with differing counts'], names.map(name => {
          const counts = comparable.map(row => row.comparison.counts);
          const sum = side => counts.reduce((total, count) => total + (count[side]?.[name] ?? 0), 0);
          return [name, sum('visual'), sum('preview'), counts.filter(count => count.delta?.[name]).length];
        })), '');
    }
    const zeroFields = group.filter(row => row.source?.fields === 0);
    lines.push('### No structural planner fields', '', ...(zeroFields.length ? zeroFields.map(row => `- ${row.path}`) : ['- None']), '');
    if (!html.length) continue;
    lines.push('### Preview cases', '', table(['Path', 'Status', 'Diagnostic', 'Edit', 'Open ms', 'Typing ms', 'Recall', 'Screenshot'], group.filter(row => row.preview).map(row => [row.path, row.preview.status, row.preview.diagnostic, row.visual?.editStatus, number(row.visual?.openMs), number(row.visual?.typingMs), number(row.comparison?.recall, 3), row.screenshot ? `[image](${row.screenshot})` : '—'])), '');
    lines.push('### Lowest recall examples', '', table(['Path', 'Recall', 'Precision', 'Screenshot'], [...comparable].sort((a, b) => a.comparison.recall - b.comparison.recall).slice(0, 10).map(row => [row.path, number(row.comparison.recall, 3), number(row.comparison.precision, 3), row.screenshot ? `[image](${row.screenshot})` : '—'])), '');
  }
  writeFileSync(join(out, 'report.md'), `${lines.join('\n')}\n`, 'utf8');
}
