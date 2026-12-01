// Pure helpers that keep docs/quality/history.json and the generated tables in
// docs/quality/README.md in step. quality-snapshot.mjs collects the numbers.
const START = '<!-- quality-log:start -->';
const END = '<!-- quality-log:end -->';

export function upsertSnapshot(history, snapshot) {
  return [...history.filter((entry) => entry.date !== snapshot.date), snapshot]
    .sort((a, b) => a.date.localeCompare(b.date));
}

const row = (cells) => `| ${cells.join(' | ')} |`;
const table = (head, rows) => [row(head), row(head.map(() => '---')), ...rows.map(row)].join('\n');
const yesNo = (value) => (value ? 'pass' : 'FAIL');
const severities = (counts) => `${counts.critical}/${counts.high}/${counts.moderate}/${counts.low}`;

function delta(current, previous) {
  if (previous === undefined || previous === null) return '';
  const change = Math.round((current - previous) * 10) / 10;
  return change === 0 ? ' (=)' : ` (${change > 0 ? '+' : ''}${change})`;
}

function coverageCell(entry, previous, name) {
  const now = entry.coverage.find((item) => item.workspace === name);
  if (!now) return '—';
  const before = previous?.coverage.find((item) => item.workspace === name);
  const suffix = name === 'api' && !entry.databaseTests ? ' †' : '';
  return `${now.lines}${delta(now.lines, before?.lines)} / ${now.branches}${suffix}`;
}

export function renderTables(history) {
  const coverage = history.map((entry, i) => {
    const previous = history[i - 1];
    const tests = entry.coverage.reduce((sum, item) => sum + item.tests, 0);
    const failed = entry.coverage.reduce((sum, item) => sum + item.failed, 0);
    return [entry.date, `\`${entry.commit}\``,
      ...['domain', 'contracts', 'api', 'mobile'].map((name) => coverageCell(entry, previous, name)),
      `${tests}${delta(tests, previous?.coverage.reduce((sum, item) => sum + item.tests, 0))}`, String(failed)];
  });
  const analysis = history.map((entry) => {
    const s = entry.staticAnalysis;
    return [entry.date, String(s.errors), String(s.warnings), String(s.complexFunctions), yesNo(s.boundaries),
      yesNo(s.typecheck), severities(entry.audit.production), severities(entry.audit.all)];
  });
  const mutationRuns = history.filter((entry) => entry.mutation);
  const mutation = mutationRuns.map((entry, i) => {
    const m = entry.mutation, previous = mutationRuns[i - 1]?.mutation;
    return [entry.date, m.scope, String(m.mutants), String(m.killed), String(m.timeout), String(m.survived),
      String(m.noCoverage), `${m.score}%${delta(m.score, previous?.score)}`, `${m.coveredScore}%`];
  });
  const notes = history.filter((entry) => entry.note).map((entry) => `- **${entry.date}:** ${entry.note}`);
  return [
    '### Test coverage (line % (change) / branch %)',
    table(['Date', 'Commit', 'Domain', 'Contracts', 'API', 'Mobile', 'Tests', 'Failed'], coverage),
    ...(history.some((entry) => !entry.databaseTests)
      ? ['† PostgreSQL-backed API suites were skipped (no `DATABASE_URL`), so API coverage is understated.'] : []),
    '### Static analysis and dependency audit',
    table(['Date', 'ESLint errors', 'ESLint warnings', 'Functions with complexity > 15', 'Boundaries',
      'Typecheck', 'Audit prod C/H/M/L', 'Audit all C/H/M/L'], analysis),
    '### Mutation testing (Stryker)',
    mutation.length ? table(['Date', 'Scope', 'Mutants', 'Killed', 'Timeout', 'Survived', 'No coverage',
      'Score (change)', 'Covered score'], mutation) : '_No mutation run recorded yet._',
    ...(notes.length ? ['### Run notes', notes.join('\n')] : [])
  ].join('\n\n');
}

export function renderQualityLog(document, history) {
  const start = document.indexOf(START), end = document.indexOf(END);
  if (start === -1 || end < start) throw new Error('docs/quality/README.md is missing the quality-log markers');
  return `${document.slice(0, start + START.length)}\n${renderTables(history)}\n${document.slice(end)}`;
}
