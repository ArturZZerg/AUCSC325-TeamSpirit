import { bodyWeightTrend, exerciseHistory, personalRecords, trainingHeatmap, weeklyMuscleSets, type LoggedWorkout } from '../src';

// Edge cases of the derived gym statistics (ADR 022): mixed loaded and bodyweight
// sets, ties, unknown exercises and the exact edges of weeks and 30-day windows.
const workout = (endedAt: string, exercises: LoggedWorkout['exercises'], unit: LoggedWorkout['unit'] = 'kg'): LoggedWorkout =>
  ({ programId: 'p', dayId: 'a', endedAt, unit, exercises });
const at = (date: string) => `${date}T18:00:00Z`;

describe('exercise history', () => {
  it('takes the top weight and best estimate from loaded sets, and reps from all sets', () => {
    const history = exerciseHistory([
      workout(at('2026-10-21'), [{ exerciseId: 'bench-press', sets: [{ weight: 60, reps: 5 }, { weight: null, reps: 10 }, { weight: 80, reps: 3 }] }]),
      workout(at('2026-10-20'), [{ exerciseId: 'bench-press', sets: [] }, { exerciseId: 'row', sets: [{ weight: 50, reps: 10 }] }]),
      workout(at('2026-10-19'), [{ exerciseId: 'row', sets: [{ weight: 50, reps: 10 }] }]),
    ], 'bench-press', 'kg', 'UTC');
    expect(history).toEqual([{ date: '2026-10-21', topWeight: 80, bestOneRepMax: 88, bestReps: 10, volume: 540, sets: 3 }]);
  });

  it('has no weight or estimate for bodyweight-only sessions', () => {
    expect(exerciseHistory([workout(at('2026-10-21'), [{ exerciseId: 'push-up', sets: [{ weight: null, reps: 20 }] }])], 'push-up', 'kg', 'UTC'))
      .toEqual([{ date: '2026-10-21', topWeight: null, bestOneRepMax: null, bestReps: 20, volume: 0, sets: 1 }]);
  });
});

describe('personal records', () => {
  it('keeps the first of two equal estimates and ignores exercises it cannot name', () => {
    const records = personalRecords([
      workout(at('2026-10-19'), [{ exerciseId: 'bench-press', sets: [{ weight: 100, reps: 6 }] }, { exerciseId: 'no-such-exercise', sets: [{ weight: 500, reps: 1 }] }]),
      workout(at('2026-10-21'), [{ exerciseId: 'bench-press', sets: [{ weight: 100, reps: 6 }, { weight: 90, reps: 1 }] }]),
    ], 'kg', 'UTC');
    expect(records).toEqual([{ exerciseId: 'bench-press', name: expect.any(String), date: '2026-10-19', weight: 100, reps: 6, oneRepMax: 120, sessions: 2 }]);
  });

  it('keeps the first record when a later equal set has floating-point noise (issue #257)', () => {
    // 100 × 3 is 110.00000000000001 before rounding; the stored record is 110.
    const records = personalRecords([
      workout(at('2026-10-19'), [{ exerciseId: 'bench-press', sets: [{ weight: 100, reps: 3 }] }]),
      workout(at('2026-10-21'), [{ exerciseId: 'bench-press', sets: [{ weight: 100, reps: 3 }] }]),
    ], 'kg', 'UTC');
    expect(records[0]).toMatchObject({ date: '2026-10-19', oneRepMax: 110, sessions: 2 });
    const beaten = personalRecords([
      workout(at('2026-10-19'), [{ exerciseId: 'bench-press', sets: [{ weight: 100, reps: 3 }] }]),
      workout(at('2026-10-23'), [{ exerciseId: 'bench-press', sets: [{ weight: 100, reps: 4 }] }]),
    ], 'kg', 'UTC');
    expect(beaten[0]).toMatchObject({ date: '2026-10-23', reps: 4, oneRepMax: 113.3 });
  });

  it('ranks bodyweight work by reps, never over a loaded record, and sorts by sessions then name', () => {
    const records = personalRecords([
      workout(at('2026-10-19'), [{ exerciseId: 'push-up', sets: [{ weight: null, reps: 15 }, { weight: null, reps: 15 }, { weight: null, reps: 12 }] }]),
      workout(at('2026-10-20'), [{ exerciseId: 'push-up', sets: [{ weight: null, reps: 18 }] }, { exerciseId: 'dips', sets: [{ weight: 10, reps: 8 }] }]),
      workout(at('2026-10-21'), [{ exerciseId: 'dips', sets: [{ weight: null, reps: 30 }] }, { exerciseId: 'bench-press', sets: [{ weight: 60, reps: 5 }] }]),
      workout(at('2026-10-22'), [{ exerciseId: 'bench-press', sets: [{ weight: 60, reps: 5 }] }]),
    ], 'kg', 'UTC');
    expect(records.map(record => [record.exerciseId, record.sessions, record.reps, record.weight])).toEqual([
      ['bench-press', 2, 5, 60], ['dips', 2, 8, 10], ['push-up', 2, 18, null],
    ].sort((a, b) => (b[1] as number) - (a[1] as number) || records.find(r => r.exerciseId === a[0])!.name.localeCompare(records.find(r => r.exerciseId === b[0])!.name)));
    expect(records.find(record => record.exerciseId === 'push-up')?.date).toBe('2026-10-20');
  });
});

describe('training calendar', () => {
  it('marks only days after today as future', () => {
    const [week] = trainingHeatmap([], '2026-10-21', 'UTC', 1);
    expect(week.map(day => [day.date, day.future])).toEqual([
      ['2026-10-19', false], ['2026-10-20', false], ['2026-10-21', false], ['2026-10-22', true], ['2026-10-23', true], ['2026-10-24', true], ['2026-10-25', true],
    ]);
  });

  it('counts sets for a week from Monday through Sunday only', () => {
    const squat = (date: string) => workout(at(date), [{ exerciseId: 'back-squat', sets: [{ weight: 100, reps: 5 }, { weight: 100, reps: 5 }] }]);
    const monday = weeklyMuscleSets([squat('2026-10-19')], '2026-10-19', 'UTC');
    expect(Object.keys(monday).length).toBeGreaterThan(0);
    expect(weeklyMuscleSets([squat('2026-10-25')], '2026-10-19', 'UTC')).toEqual(monday);
    expect(weeklyMuscleSets([squat('2026-10-18'), squat('2026-10-26')], '2026-10-19', 'UTC')).toEqual({});
    expect(weeklyMuscleSets([workout(at('2026-10-20'), [{ exerciseId: 'no-such-exercise', sets: [{ weight: 1, reps: 1 }] }])], '2026-10-19', 'UTC')).toEqual({});
  });
});

describe('body weight trend', () => {
  it('sorts entries, averages the last seven days and compares with the average 30 days earlier', () => {
    const trend = bodyWeightTrend([
      { date: '2026-10-24', weight: 77, unit: 'kg' }, { date: '2026-09-01', weight: 80, unit: 'kg' },
      { date: '2026-09-24', weight: 79, unit: 'kg' }, { date: '2026-09-30', weight: 78, unit: 'kg' },
    ], 'kg');
    expect(trend.points.map(point => [point.date, point.average])).toEqual([['2026-09-01', 80], ['2026-09-24', 79], ['2026-09-30', 78.5], ['2026-10-24', 77]]);
    expect(trend).toMatchObject({ latest: 77, change30: -2 });
  });

  it('has no change without a reading at least 30 days earlier', () => {
    expect(bodyWeightTrend([{ date: '2026-10-01', weight: 70, unit: 'kg' }, { date: '2026-10-24', weight: 69, unit: 'kg' }], 'kg').change30).toBeNull();
    expect(bodyWeightTrend([], 'kg')).toEqual({ points: [], latest: null, change30: null });
  });
});
