import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const thisFile = fileURLToPath(import.meta.url);

function run(command, args, { cwd = root, log, env = process.env } = {}) {
  const fd = log === undefined ? undefined : openSync(log, 'w');
  try {
    const result = spawnSync(command, args, {
      cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', fd ?? 'pipe', 'inherit'],
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`${command} ${args[0]} failed (${result.signal ?? result.status})${log ? ` — see ${log}` : ''}`);
    }
    return result.stdout;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function sourcePath(path, from = root) {
  return relative(root, resolve(from, path));
}

const rustSourceRoot = '/__librepaper_coverage_workspace__';

function rustSourcePath(path) {
  return path.startsWith(`${rustSourceRoot}/`) ? relative(rustSourceRoot, path) : sourcePath(path);
}

function lineCounts(covered, total, uncovered) {
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(covered) ||
      total <= 0 || covered < 0 || covered > total || !Array.isArray(uncovered) ||
      uncovered.length !== total - covered || new Set(uncovered).size !== uncovered.length ||
      uncovered.some(line => !Number.isSafeInteger(line) || line < 1)) {
    throw new Error('Coverage counters or uncovered line numbers are invalid');
  }
  return { covered, total, uncovered };
}

export function parseRust(lcov, tracked, normalize = rustSourcePath) {
  const files = {};
  for (const record of lcov.trim().split('end_of_record')) {
    const rows = record.trim().split('\n');
    const source = rows.find(row => row.startsWith('SF:'));
    if (!source) continue;
    const path = normalize(source.slice(3));
    if (!tracked.has(path)) continue;
    if (Object.hasOwn(files, path)) throw new Error(`Duplicate Rust coverage file ${path}`);
    const lines = rows.filter(row => row.startsWith('DA:')).map(row => {
      const [line, hits] = row.slice(3).split(',').map(Number);
      if (!Number.isSafeInteger(line) || line < 1 || !Number.isFinite(hits) || hits < 0) {
        throw new Error(`Invalid Rust line coverage for ${path}`);
      }
      return [line, hits];
    });
    if (lines.length === 0) continue;
    if (new Set(lines.map(([line]) => line)).size !== lines.length) {
      throw new Error(`Duplicate Rust line coverage for ${path}`);
    }
    const uncovered = lines.filter(([, hits]) => hits === 0).map(([line]) => line);
    files[path] = lineCounts(lines.length - uncovered.length, lines.length, uncovered);
  }
  return files;
}

export function parseWeb(summary, tracked, normalize = path => sourcePath(path, join(root, 'web'))) {
  const records = new Map();
  if (!Array.isArray(summary?.files)) throw new Error('No Node coverage summary');
  for (const entry of summary.files) {
    const path = normalize(entry.path);
    if (!tracked.has(path) || entry.totalLineCount === 0) continue;
    const mappedTypeScript = /\.(?:[cm]?ts|tsx)$/.test(path);
    if (!Array.isArray(entry.lines) || (!mappedTypeScript && entry.lines.length !== entry.totalLineCount) ||
        new Set(entry.lines.map(line => line.line)).size !== entry.lines.length ||
        entry.lines.some(({ line, count }) => !Number.isSafeInteger(line) || line < 1 || line > entry.totalLineCount ||
          !Number.isFinite(count) || count < 0)) {
      throw new Error(`Node line coverage is invalid for ${path}`);
    }
    const uncovered = entry.lines.filter(line => line.count === 0).map(line => line.line);
    lineCounts(entry.coveredLineCount, entry.totalLineCount, uncovered);
    const previous = records.get(path);
    if (!previous) {
      records.set(path, {
        totalLineCount: entry.totalLineCount,
        lines: new Set(entry.lines.map(line => line.line)),
        uncovered: new Set(uncovered),
      });
      continue;
    }
    if (previous.totalLineCount !== entry.totalLineCount || previous.lines.size !== entry.lines.length ||
        entry.lines.some(line => !previous.lines.has(line.line))) {
      throw new Error(`Incompatible Node line ranges for ${path}`);
    }
    for (const line of entry.lines) {
      if (line.count > 0) previous.uncovered.delete(line.line);
    }
  }
  // Node treats omitted source-map lines as covered in its file totals.
  return Object.fromEntries([...records].filter(([, { lines }]) => lines.size > 0)
    .map(([path, { lines, uncovered }]) => [
      path, lineCounts(lines.size - uncovered.size, lines.size, [...uncovered].sort((a, b) => a - b)),
    ]));
}

// Node test reporter. Capture structured coverage while retaining the test log.
export default async function* coverageReporter(events) {
  const { tap } = await import('node:test/reporters');
  async function* capture() {
    for await (const event of events) {
      if (event.type === 'test:coverage') {
        writeFileSync(process.env.LIBREPAPER_WEB_COVERAGE, JSON.stringify(event.data.summary));
      }
      if (event.type === 'test:summary' && event.data.file === undefined && event.data.counts.passed > 0) {
        writeFileSync(process.env.LIBREPAPER_WEB_TESTS, JSON.stringify(event.data.counts));
      }
      yield event;
    }
  }
  yield* tap(capture());
}

function webCoverage(output, tracked) {
  const cwd = join(root, 'web');
  run('bun', ['run', 'i18n'], { cwd, log: join(output, 'web-i18n.txt') });
  run('node', [
    '--experimental-transform-types', '--import', './tests/helpers/ts-resolve.mjs',
    '--test-concurrency=1', '--test',
    'tests/unit/document-index-latex.mjs',
    'tests/unit/document-index-markdown.mjs',
    'tests/unit/latex-language.mjs',
  ], { cwd, log: join(output, 'web-timing.txt') });
  const coverage = join(output, 'web-coverage.json');
  const counts = join(output, 'web-counts.json');
  run('node', [
    '--enable-source-maps', '--experimental-transform-types', '--import', './tests/helpers/ts-resolve.mjs',
    '--experimental-test-coverage', '--test-coverage-include=src/**',
    '--test-coverage-exclude=src/lib/paraglide/**', '--test-concurrency=3',
    '--test-reporter', thisFile,
    '--test', 'tests/unit/*.mjs', 'tests/unit/*.js',
  ], {
    cwd, log: join(output, 'web-tests.txt'),
    env: { ...process.env, LIBREPAPER_WEB_COVERAGE: coverage, LIBREPAPER_WEB_TESTS: counts },
  });
  const tests = readJson(counts);
  return { files: parseWeb(readJson(coverage), tracked), tests };
}

export function rustTestCounts(log) {
  const results = [...log.matchAll(/^test result: ok\. (\d+) passed; 0 failed; (\d+) ignored;/gm)];
  const result = results.at(-1);
  return result && { passed: Number(result[1]), ignored: Number(result[2]) };
}

function rustCoverage(output, tracked, llvm) {
  const metadata = JSON.parse(run('cargo', ['metadata', '--format-version=1', '--no-deps']));
  const binaries = [];
  const profiles = [];
  const targets = [];
  for (const pkg of metadata.packages.filter(pkg => metadata.workspace_members.includes(pkg.id))) {
    const unitTargets = pkg.targets.filter(target => target.kind.some(kind => kind === 'lib' || kind === 'bin'));
    if (unitTargets.length === 0) throw new Error(`No library or binary targets in workspace package ${pkg.name}`);
    for (const target of unitTargets) {
      const kind = target.kind.includes('lib') ? 'lib' : 'bin';
      const label = `${pkg.name}-${kind}-${target.name}`;
      if (!target.test) {
        targets.push({ package: pkg.name, target: target.name, kind, skipped: 'Cargo target disables tests' });
        continue;
      }
      if (target.required_features?.length || target['required-features']?.length) {
        throw new Error(`Unit target ${label} requires feature selection`);
      }
      const args = kind === 'lib' ? ['--lib'] : ['--bin', target.name];
      const cargoLog = join(output, `${label}.cargo.jsonl`);
      run('cargo', [
        'rustc', '-p', pkg.name, '--profile', 'test', ...args, '--message-format=json',
        '--', '-C', 'instrument-coverage', `--remap-path-prefix=${root}=${rustSourceRoot}`,
      ], { log: cargoLog });
      const artifacts = readFileSync(cargoLog, 'utf8').trim().split('\n').map(JSON.parse).filter(message =>
        message.reason === 'compiler-artifact' && message.package_id === pkg.id &&
        message.target.name === target.name && message.target.kind.includes(kind) &&
        message.profile.test && message.executable,
      );
      if (artifacts.length !== 1) throw new Error(`Expected one unit harness for ${label}`);
      const binary = artifacts[0].executable;
      if (binaries.includes(binary)) throw new Error(`Duplicate unit harness for ${label}`);
      const profileDirectory = join(output, `${label}.profiles`);
      mkdirSync(profileDirectory);
      const testLog = join(output, `${label}.tests.txt`);
      run(binary, [], {
        cwd: dirname(pkg.manifest_path), log: testLog,
        env: { ...process.env, LLVM_PROFILE_FILE: join(profileDirectory, '%p.profraw') },
      });
      const counts = rustTestCounts(readFileSync(testLog, 'utf8'));
      const harnessProfiles = readdirSync(profileDirectory, { withFileTypes: true })
        .filter(entry => entry.isFile() && /^\d+\.profraw$/.test(entry.name))
        .map(entry => join(profileDirectory, entry.name));
      if (!counts || harnessProfiles.length === 0) throw new Error(`No unit result or raw profile for ${label}`);
      targets.push({ package: pkg.name, target: target.name, kind, ...counts });
      binaries.push(binary);
      profiles.push(...harnessProfiles);
    }
  }
  if (binaries.length === 0 || !targets.some(target => target.passed > 0)) {
    throw new Error('No Rust workspace unit tests passed');
  }
  const profdata = join(output, 'rust.profdata');
  run(join(llvm, 'llvm-profdata'), ['merge', '-sparse', ...profiles, '-o', profdata]);
  const lcov = join(output, 'rust.lcov');
  run(join(llvm, 'llvm-cov'), [
    'export', '--format=lcov', `--instr-profile=${profdata}`, binaries[0],
    ...binaries.slice(1).flatMap(binary => ['--object', binary]),
  ], { log: lcov });
  return { files: parseRust(readFileSync(lcov, 'utf8'), tracked), targets };
}

function addInventory(result, paths) {
  if (Object.keys(result.files).length === 0) throw new Error('No coverage reported for tracked source files');
  const totals = Object.values(result.files).reduce((sum, file) => ({
    covered: sum.covered + file.covered,
    total: sum.total + file.total,
  }), { covered: 0, total: 0 });
  return {
    ...result, totals,
    unmeasured: paths.filter(path => !Object.hasOwn(result.files, path)),
  };
}

const languages = ['rust', 'web'];
const scope = {
  rust: 'Workspace lib/bin unit harnesses with default features. Line coverage may include inline tests. Dependencies, integration tests, doctests and non-workspace crates are outside this run.',
  web: 'Node web unit suite and tracked JavaScript and TypeScript source under web/src. Svelte, generated untracked sources, integration tests and browser tests are outside this run.',
};

export function compareReports(baseline, current) {
  if (baseline?.version !== current.version) throw new Error('Unsupported baseline coverage report version');
  return Object.fromEntries(languages.map(language => {
    const before = baseline[language]?.files;
    if (baseline.scope?.[language] !== current.scope[language] ||
        !before || Object.keys(before).length === 0 || Array.isArray(before)) {
      throw new Error(`Missing or incompatible baseline coverage for ${language}`);
    }
    for (const file of Object.values(before)) lineCounts(file.covered, file.total, file.uncovered);
    const after = current[language].files;
    const changed = {};
    const added = [];
    const removed = [];
    for (const path of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
      if (!Object.hasOwn(before, path)) added.push(path);
      else if (!Object.hasOwn(after, path)) removed.push(path);
      else if (before[path].total !== after[path].total || before[path].covered !== after[path].covered) {
        changed[path] = {
          before: { covered: before[path].covered, total: before[path].total },
          after: { covered: after[path].covered, total: after[path].total },
        };
      }
    }
    return [language, { changed, added, removed }];
  }));
}

function formatCounts({ covered, total }) {
  return `${covered}/${total} (${(100 * covered / total).toFixed(2)}%)`;
}

function summary(report) {
  const lines = [`Revision ${report.revision}`];
  if (report.baselineWarning) lines.push(report.baselineWarning);
  for (const language of languages) {
    const { totals, files, unmeasured, tests, targets } = report[language];
    lines.push('', `${language} — ${formatCounts(totals)} measured lines`, report.scope[language]);
    if (tests) lines.push(`  Tests: ${tests.passed} passed, ${tests.skipped} skipped, ${tests.todo} todo`);
    for (const target of targets ?? []) {
      lines.push(`  ${target.package}/${target.kind}/${target.target}: ${target.skipped ?? `${target.passed} passed, ${target.ignored} ignored`}`);
    }
    for (const path of Object.keys(files).sort()) {
      const file = files[path];
      lines.push(`  ${path} ${formatCounts(file)}${file.uncovered.length ? ` | uncovered lines ${file.uncovered.join(', ')}` : ''}`);
    }
    lines.push(`  ${unmeasured.length} tracked source files without line data`);
    lines.push(...unmeasured.map(path => `  unmeasured  ${path}`));
    const comparison = report.comparison?.[language];
    if (comparison) {
      lines.push(`  Compared with ${report.baselineRevision ?? 'baseline'}`);
      for (const [path, { before, after }] of Object.entries(comparison.changed)) {
        lines.push(`  ${path} ${formatCounts(before)} → ${formatCounts(after)}`);
      }
      lines.push(...comparison.added.map(path => `  newly measured  ${path}`));
      lines.push(...comparison.removed.map(path => `  no longer measured  ${path}`));
      if (!Object.keys(comparison.changed).length && !comparison.added.length && !comparison.removed.length) {
        lines.push('  Line counts are unchanged');
      }
    }
  }
  return lines.join('\n') + '\n';
}

function main(args) {
  if (args.length < 1 || args.length > 2 || args.some(arg => !arg)) {
    throw new Error('Usage: coverage-wide.sh OUTPUT_DIRECTORY [BASELINE_COVERAGE_JSON]');
  }
  const [directory, baselinePath] = args;
  const baseline = baselinePath ? readJson(resolve(baselinePath)) : undefined;
  const host = run('rustc', ['-vV']).match(/^host: (.+)$/m)?.[1];
  if (!host) throw new Error('Could not determine the active Rust toolchain host');
  const llvm = join(run('rustc', ['--print', 'sysroot']).trim(), 'lib', 'rustlib', host, 'bin');
  if (!['llvm-cov', 'llvm-profdata'].every(tool => existsSync(join(llvm, tool)))) {
    throw new Error('Install llvm-tools-preview for the active Rust toolchain');
  }
  const revision = run('git', ['rev-parse', 'HEAD']).trim();
  const paths = run('git', ['ls-files', '-z', '--', 'crates', 'web/src']).split('\0').sort();
  const rust = paths.filter(path => /^crates\/[^/]+\/src\/.*\.rs$/.test(path));
  const web = paths.filter(path => /^web\/src\/.*\.(?:[cm]?[jt]s|[jt]sx)$/.test(path));
  mkdirSync(directory, { recursive: true });
  const output = mkdtempSync(join(resolve(directory), 'coverage-wide.'));
  console.log(`Coverage output: ${output}`);
  const report = {
    version: 2, revision, scope,
    web: addInventory(webCoverage(output, new Set(web)), web),
    rust: addInventory(rustCoverage(output, new Set(rust), llvm), rust),
  };
  if (baseline) {
    if (baseline.version !== report.version || languages.some(key => baseline.scope?.[key] !== scope[key])) {
      report.baselineWarning = 'Baseline version or scope differs. Reporting absolute coverage only.';
      console.warn(report.baselineWarning);
    } else {
      report.comparison = compareReports(baseline, report);
      report.baselineRevision = baseline.revision;
    }
  }
  writeFileSync(join(output, 'summary.txt'), summary(report));
  writeFileSync(join(output, 'coverage.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`Reports: ${join(output, 'summary.txt')} and ${join(output, 'coverage.json')}`);
}

if (process.argv[1] && resolve(process.argv[1]) === thisFile) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
