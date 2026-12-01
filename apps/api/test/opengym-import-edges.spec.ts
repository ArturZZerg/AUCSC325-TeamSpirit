import { parseOpenGym } from '../src/integrations/opengym/opengym-import';

// Edge cases of an openGym backup (ADR 022): missing fields fall back to sensible
// defaults, out-of-range values are clamped, and unusable rows are skipped and counted.
const end = Date.parse('2026-10-20T19:00:00Z');

describe('openGym import defaults and limits', () => {
  it('uses every routine as a day when no week is planned, with default and clamped targets', () => {
    const result = parseOpenGym({ routines: [
      { id: 'r one', name: '   ', ex: [
        { id: 'own-a' },
        { id: 'own-b', sets: 50, reps: 0, repsMin: 9, restSec: -5, note: '  Slow  ' },
        { id: 'own-a', sets: 1 },
      ] },
    ], customEx: [{ id: 'own-a', n: 'sled drag', eq: 'mystery', tg: 'mystery' }, { id: 'own-b', n: 'rope climb', eq: 'rope', tg: 'lats' }] });
    expect(result.unit).toBe('kg');
    expect(result.days).toEqual([{ id: 'r-one', name: 'Imported workout', focus: '', exercises: [
      { sourceKey: 'opengym:own-a', sets: 3, repMin: 10, repMax: 10, restSeconds: 90, note: null },
      { sourceKey: 'opengym:own-b', sets: 10, repMin: 1, repMax: 1, restSeconds: 0, note: 'Slow' },
    ] }]);
    expect(result.exercises.map(item => [item.name, item.equipment, item.load, item.muscles])).toEqual([
      ['Sled drag', 'other', 'external', ['core']],
      ['Rope climb', 'cable', 'external', ['back']],
    ]);
  });

  it('dates a workout from its day when it has no end time, and skips one with neither', () => {
    const { workouts, skipped } = parseOpenGym({ workouts: [
      { id: 'dated', d: '2026-10-21', entries: [{ id: 'own', sets: [{ w: 20, r: 5 }] }] },
      { id: 'undated', entries: [{ id: 'own', sets: [{ w: 20, r: 5 }] }] },
    ] });
    expect(workouts.map(item => [item.requestKey, item.startedAt, item.endedAt])).toEqual([
      ['opengym-dated', '2026-10-21T17:00:00.000Z', '2026-10-21T18:00:00.000Z'],
    ]);
    expect(skipped).toBe(1);
  });

  it('assumes one hour when the start is after the end, and caps a long session at five hours', () => {
    const { workouts } = parseOpenGym({ workouts: [
      { id: 'backwards', start: end + 60_000, end, entries: [{ id: 'own', sets: [{ r: 5 }] }] },
      { id: 'marathon', start: end - 9 * 3600_000, end, entries: [{ id: 'own', sets: [{ r: 5 }] }] },
    ] });
    expect(workouts.map(item => (Date.parse(item.endedAt) - Date.parse(item.startedAt)) / 3600_000)).toEqual([1, 5]);
  });

  it('cleans set values: negative or missing weight is zero, reps and weight are capped, odd RIR is dropped', () => {
    const { workouts } = parseOpenGym({ workouts: [{ id: 'sets', end, name: '  ', note: '  ', entries: [{ id: 'own', sets: [
      { w: -10, r: 5, rir: 9 }, { w: 2000, r: 250.4, rir: 2.4 }, { r: 3, rir: -1 }, { w: 30, r: 0 }, { w: 30, r: 5, done: false },
    ] }] }] });
    expect(workouts[0]).toMatchObject({ title: 'Workout', note: null, dayId: 'workout-sets' });
    expect(workouts[0].exercises[0].sets).toEqual([
      { weight: 0, reps: 5, rir: null }, { weight: 1500, reps: 100, rir: 2 }, { weight: 0, reps: 3, rir: null },
    ]);
  });

  it('files a workout without a routine under an archived day named after it', () => {
    const { days, workouts } = parseOpenGym({ workouts: [{ id: 'solo', end, name: 'Hotel gym', entries: [{ id: 'own', sets: [{ r: 8 }] }] }] });
    expect(days).toEqual([{ id: 'workout-solo', name: 'Hotel gym', focus: '', archived: true, exercises: [] }]);
    expect(workouts[0].dayId).toBe('workout-solo');
  });

  it('keeps one body weight per date and drops impossible values', () => {
    const { bodyWeights } = parseOpenGym({ workouts: [], bodyweight: [
      { d: '2026-10-19', w: 70.04 }, { d: '2026-10-19', w: 71.26 }, { d: '2026-10-20', w: 19 }, { d: '2026-10-21', w: 1001 }, { d: 'yesterday', w: 70 },
    ] });
    expect(bodyWeights).toEqual([{ date: '2026-10-19', weight: 71.3 }]);
  });

  it('rejects a backup that has neither workouts nor routines', () => {
    expect(() => parseOpenGym({ unit: 'kg', bodyweight: [] })).toThrow('not an openGym backup');
    expect(() => parseOpenGym(null)).toThrow('not an openGym backup');
  });
});
