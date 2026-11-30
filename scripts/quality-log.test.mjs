import assert from 'node:assert/strict';
import test from 'node:test';
import { renderQualityLog, upsertSnapshot } from './quality-log.mjs';

const snapshot = (date, lines, mutationScore, databaseTests = true) => ({
  date, commit: 'abc1234', databaseTests, note: '',
  coverage: [{ workspace: 'domain', tests: 10, failed: 0, lines, branches: 80 },
    { workspace: 'api', tests: 5, failed: 0, lines: 70, branches: 60 }],
  staticAnalysis: { errors: 0, warnings: 1, complexFunctions: 2, boundaries: true, typecheck: true },
  audit: { production: { critical: 0, high: 1, moderate: 2, low: 0 }, all: { critical: 0, high: 1, moderate: 3, low: 0 } },
  mutation: mutationScore === null ? null : { scope: 'packages/domain', mutants: 100, killed: 70, timeout: 1,
    survived: 20, noCoverage: 9, score: mutationScore, coveredScore: 78 }
});
const page = 'intro\n<!-- quality-log:start -->\nstale\n<!-- quality-log:end -->\nfooter\n';

test('re-recording a date replaces that snapshot and keeps chronological order', () => {
  const history = upsertSnapshot([snapshot('2026-10-20', 80, 70), snapshot('2026-10-27', 81, 71)], snapshot('2026-10-20', 85, 72));
  assert.deepEqual(history.map((entry) => [entry.date, entry.coverage[0].lines]), [['2026-10-20', 85], ['2026-10-27', 81]]);
});

test('tables show week-over-week change and keep surrounding text', () => {
  const output = renderQualityLog(page, [snapshot('2026-10-20', 80, 70), snapshot('2026-10-27', 82.5, 68)]);
  assert.match(output, /^intro\n/);
  assert.match(output, /footer\n$/);
  assert.doesNotMatch(output, /stale/);
  assert.match(output, /\| 2026-10-27 \| `abc1234` \| 82\.5 \(\+2\.5\) \/ 80 \|/);
  assert.match(output, /68% \(-2\)/);
  assert.doesNotMatch(output, /†/);
});

test('mutation history skips weeks without a mutation run and flags skipped database suites', () => {
  const output = renderQualityLog(page, [snapshot('2026-10-13', 80, 60), snapshot('2026-10-20', 80, null, false), snapshot('2026-10-27', 80, 65)]);
  assert.match(output, /65% \(\+5\)/);
  assert.doesNotMatch(output, /\| 2026-10-20 \| packages\/domain/);
  assert.match(output, /70 \(=\) \/ 60 †/);
});

test('a page without markers is rejected instead of silently overwritten', () => {
  assert.throws(() => renderQualityLog('no markers', []), /markers/);
});
