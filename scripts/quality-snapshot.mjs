// Records one dated quality snapshot (coverage, static analysis, dependency
// audit and optional mutation testing) in docs/quality so trends stay visible.
// Usage: node scripts/quality-snapshot.mjs [--mutation] [--date YYYY-MM-DD] [--note "text"]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderQualityLog, upsertSnapshot } from './quality-log.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const option = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
const withMutation = args.includes('--mutation');
const date = option('--date') ?? new Date().toISOString().slice(0, 10);
if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Invalid --date ${date}`);
const work = mkdtempSync(join(tmpdir(), 'campusflow-quality-'));

function run(command, cwd = root) {
  console.log(`> ${command}`);
  const result = spawnSync(command, { cwd, shell: true, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return { ok: result.status === 0, stdout: result.stdout ?? '' };
}
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const pct = (value) => Math.round(value * 10) / 10;

const workspaces = [
  { name: 'domain', dir: 'packages/domain', config: 'jest.config.cjs', from: ['src/**/*.ts'] },
  { name: 'contracts', dir: 'packages/contracts', config: 'jest.config.cjs', from: ['src/**/*.ts'] },
  { name: 'api', dir: 'apps/api', config: 'jest.config.cjs', from: ['src/**/*.ts', '!src/main.ts'] },
  { name: 'mobile', dir: 'apps/mobile', config: 'jest.config.js', from: ['src/**/*.{ts,tsx}', 'app/**/*.{ts,tsx}'] }
];

function coverage({ name, dir, config, from }) {
  const out = join(work, name);
  const collect = from.map((glob) => `--collectCoverageFrom="${glob}"`).join(' ');
  const result = run(`npx jest --config ${config} --runInBand --silent --coverage --coverageReporters=json-summary `
    + `--coverageDirectory="${out}" ${collect} --json --outputFile="${join(out, 'results.json')}"`, join(root, dir));
  const total = readJson(join(out, 'coverage-summary.json')).total;
  const tests = readJson(join(out, 'results.json'));
  return {
    workspace: name, passed: result.ok, tests: tests.numTotalTests, failed: tests.numFailedTests,
    skipped: tests.numPendingTests, lines: total.lines.pct, statements: total.statements.pct,
    functions: total.functions.pct, branches: total.branches.pct
  };
}

function lint() {
  const scan = (extra) => {
    const file = join(work, `eslint-${extra ? 'complexity' : 'base'}.json`);
    run(`npx eslint apps packages scripts ${extra} -f json -o "${file}"`);
    return readJson(file);
  };
  const base = scan('');
  const complex = scan('--rule "complexity: [warn, 15]"')
    .flatMap((file) => file.messages).filter((message) => message.ruleId === 'complexity');
  return {
    errors: base.reduce((sum, file) => sum + file.errorCount, 0),
    warnings: base.reduce((sum, file) => sum + file.warningCount, 0),
    complexFunctions: complex.length,
    boundaries: run('node scripts/check-boundaries.mjs').ok,
    typecheck: run('npm run typecheck').ok
  };
}

function audit(scope) {
  const counts = JSON.parse(run(`npm audit --json ${scope}`).stdout).metadata.vulnerabilities;
  return { critical: counts.critical, high: counts.high, moderate: counts.moderate, low: counts.low };
}

function mutation() {
  const dir = join(root, 'packages/domain');
  run('npx stryker run', dir);
  const report = readJson(join(dir, 'reports/mutation/mutation.json'));
  const statuses = Object.values(report.files).flatMap((file) => file.mutants.map((mutant) => mutant.status));
  const count = (status) => statuses.filter((value) => value === status).length;
  const killed = count('Killed'), timeout = count('Timeout'), survived = count('Survived'), noCoverage = count('NoCoverage');
  const valid = killed + timeout + survived + noCoverage;
  return {
    scope: 'packages/domain', mutants: valid, killed, timeout, survived, noCoverage,
    score: pct(((killed + timeout) / valid) * 100),
    coveredScore: pct(((killed + timeout) / (valid - noCoverage)) * 100)
  };
}

run('npm run build:shared');
const snapshot = {
  date,
  commit: run('git rev-parse --short HEAD').stdout.trim(),
  databaseTests: Boolean(process.env.DATABASE_URL),
  note: option('--note') ?? '',
  coverage: workspaces.map(coverage),
  staticAnalysis: lint(),
  audit: { production: audit('--omit=dev'), all: audit('') },
  mutation: withMutation ? mutation() : null
};

const docs = join(root, 'docs/quality');
if (!existsSync(docs)) mkdirSync(docs, { recursive: true });
const historyPath = join(docs, 'history.json');
const history = upsertSnapshot(existsSync(historyPath) ? readJson(historyPath) : [], snapshot);
writeFileSync(historyPath, `${JSON.stringify(history, null, 2)}\n`);
const logPath = join(docs, 'README.md');
writeFileSync(logPath, renderQualityLog(readFileSync(logPath, 'utf8'), history));
console.log(`Recorded quality snapshot ${date} in docs/quality.`);
