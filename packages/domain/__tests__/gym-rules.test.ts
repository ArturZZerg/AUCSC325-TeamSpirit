import {
  estimateDayMinutes, estimateProgramMinutes, estimatedOneRepMax, gymWeek, lastPerformance, nextProgramDay, personalBests, progressionAdvice,
  weightStep, workoutVolume, type GymExercise, type LoggedWorkout, type TrainingProgram,
} from '../src';

// Exact boundaries and messages of the strength-training rules (ADR 020). Each case
// pins one decision a student sees: the suggested weight, the target reps or the advice text.
const exercise = (load: GymExercise['load'], equipment: GymExercise['equipment'] = 'barbell'): GymExercise =>
  ({ id: 'move', name: 'Move', muscles: ['chest'], equipment, load, cue: '' });
const barbell = exercise('external'), dumbbell = exercise('external', 'dumbbell'), bodyweight = exercise('bodyweight', 'bodyweight'), added = exercise('added', 'bodyweight');
const plan = { exerciseId: 'move', sets: 3, repMin: 8, repMax: 12, restSeconds: 120 };
const sets = (weight: number | null, ...reps: number[]) => reps.map(value => ({ weight, reps: value }));
const last = (date: string, logged: { weight: number | null; reps: number }[]) => ({ date, sets: logged });
const today = '2026-10-23';
const workout = (endedAt: string, exercises: LoggedWorkout['exercises'], extra: Partial<LoggedWorkout> = {}): LoggedWorkout =>
  ({ programId: 'p', dayId: 'a', endedAt, unit: 'kg', exercises, ...extra });

describe('weight steps', () => {
  it.each([
    [added, 'kg', 2.5], [added, 'lb', 5], [barbell, 'kg', 2.5], [barbell, 'lb', 5], [exercise('external', 'machine'), 'kg', 5],
    [exercise('external', 'machine'), 'lb', 10], [exercise('external', 'kettlebell'), 'kg', 4], [exercise('external', 'band'), 'kg', 1], [dumbbell, 'kg', 2],
  ] as const)('%#: %j in %s steps by %d', (item, unit, step) => {
    expect(weightStep(item, unit)).toBe(step);
  });
});

describe('first and returning sessions', () => {
  it('asks for a baseline, without weight for bodyweight work and from zero for added load', () => {
    expect(progressionAdvice(plan, bodyweight, undefined, today, 'kg')).toEqual({ kind: 'first', targets: sets(null, 8, 8, 8),
      message: 'Aim for 3 × 8–12 with good form. Your first session sets the baseline.' });
    expect(progressionAdvice(plan, barbell, undefined, today, 'kg')).toEqual({ kind: 'first', targets: sets(null, 8, 8, 8),
      message: 'Pick a weight you can lift for 3 × 8–12 with 1–2 reps to spare. Your first session sets the baseline.' });
    expect(progressionAdvice(plan, added, undefined, today, 'kg').targets).toEqual(sets(0, 8, 8, 8));
  });

  it('eases back in from exactly three weeks away, but not after twenty days', () => {
    const returning = progressionAdvice(plan, barbell, last('2026-10-02', sets(60, 12, 12, 12)), today, 'kg');
    expect(returning).toEqual({ kind: 'returning', targets: sets(60, 8, 8, 8),
      message: 'Welcome back! Start at your last weight for the bottom of the range and leave a few reps in the tank. Drop the weight if it feels heavy.' });
    expect(progressionAdvice(plan, barbell, last('2026-10-03', sets(60, 12, 12, 12)), today, 'kg').kind).toBe('increase');
  });
});

describe('moving up', () => {
  it('adds the equipment step, resets to the bottom of the range and prints half units', () => {
    expect(progressionAdvice(plan, dumbbell, last('2026-10-20', sets(22.5, 12, 13, 12)), today, 'lb')).toEqual({ kind: 'increase', targets: sets(27.5, 8, 8, 8),
      message: 'Every set reached 12 reps — time to level up. Try 27.5 lb for 8+ reps if your form stayed clean.' });
    expect(progressionAdvice(plan, barbell, last('2026-10-20', sets(60, 12, 12, 12)), today, 'kg').message).toContain('Try 62.5 kg for 8+ reps');
  });

  it('starts added load from zero and only counts the prescribed sets', () => {
    const advice = progressionAdvice(plan, added, last('2026-10-20', [...sets(0, 12, 12, 12), { weight: 0, reps: 3 }]), today, 'kg');
    expect(advice).toMatchObject({ kind: 'increase', targets: sets(2.5, 8, 8, 8) });
  });

  it('makes bodyweight work harder instead of heavier', () => {
    expect(progressionAdvice(plan, bodyweight, last('2026-10-20', sets(null, 12, 12, 12)), today, 'kg')).toEqual({ kind: 'increase', targets: sets(null, 12, 12, 12),
      message: 'You hit the top of the range on every set. Make it harder: slow the lowering phase to 3 seconds or move to a harder variation.' });
  });
});

describe('holding and building', () => {
  it('holds the weight when a set falls below the range, and reaching the bottom is enough', () => {
    expect(progressionAdvice(plan, barbell, last('2026-10-20', sets(60, 9, 7, 8)), today, 'kg')).toEqual({ kind: 'hold', targets: sets(60, 8, 8, 8),
      message: 'Some sets fell below 8 reps. Stay at 60 kg and focus on clean reps; if it happens again, go a little lighter.' });
    expect(progressionAdvice(plan, bodyweight, last('2026-10-20', sets(null, 9, 7, 8)), today, 'kg').message)
      .toBe('Some sets fell below 8 reps. Rest a little longer and focus on clean reps.');
    expect(progressionAdvice(plan, barbell, last('2026-10-20', sets(60, 8, 8, 8)), today, 'kg').kind).toBe('build');
  });

  it('asks for one working weight when weights varied', () => {
    expect(progressionAdvice(plan, barbell, last('2026-10-20', [{ weight: 60, reps: 9 }, { weight: 62.5, reps: 13 }, { weight: 60, reps: 10 }]), today, 'kg'))
      .toEqual({ kind: 'build', targets: sets(60, 9, 12, 10), message: 'Your weights varied last time. Repeat what you managed and settle on one working weight.' });
  });

  it('asks to complete missing sets', () => {
    expect(progressionAdvice(plan, barbell, last('2026-10-20', sets(60, 10, 9)), today, 'kg')).toEqual({ kind: 'build', targets: sets(60, 10, 9, 8),
      message: 'Last time you logged 2 of 3 sets. Aim to complete all 3 today.' });
    expect(progressionAdvice(plan, barbell, last('2026-10-20', []), today, 'kg').message).toBe('Last time you logged 0 of 3 sets. Aim to complete all 3 today.');
  });

  it('adds one rep to the first weakest set', () => {
    expect(progressionAdvice(plan, barbell, last('2026-10-20', sets(60, 10, 9, 9)), today, 'kg'))
      .toEqual({ kind: 'build', targets: sets(60, 10, 10, 9), message: 'Same weight, one more rep on set 2. Small wins add up.' });
    expect(progressionAdvice(plan, barbell, last('2026-10-20', sets(60, 8, 12, 12)), today, 'kg'))
      .toEqual({ kind: 'build', targets: sets(60, 9, 12, 12), message: 'Same weight, one more rep on set 1. Small wins add up.' });
    expect(progressionAdvice(plan, barbell, last('2026-10-20', sets(60, 12, 11, 12)), today, 'kg').targets).toEqual(sets(60, 12, 12, 12));
  });
});

describe('last performance', () => {
  const bench = (weight: number | null, reps: number) => ({ exerciseId: 'bench', sets: [{ weight, reps }] });
  it('uses the newest workout that has sets for the exercise, in any order', () => {
    const older = workout('2026-10-20T18:00:00Z', [bench(60, 8), { exerciseId: 'row', sets: sets(50, 10) }]);
    const newer = workout('2026-10-22T18:00:00Z', [bench(62.5, 8), { exerciseId: 'row', sets: [] }]);
    expect(lastPerformance([older, newer], 'bench', 'kg', 'UTC')).toEqual({ date: '2026-10-22', sets: [{ weight: 62.5, reps: 8 }] });
  });

  it('skips a newer workout where the exercise has no sets, or is missing', () => {
    const older = workout('2026-10-20T18:00:00Z', [bench(60, 8)]);
    const empty = workout('2026-10-21T18:00:00Z', [{ exerciseId: 'bench', sets: [] }]);
    const other = workout('2026-10-22T18:00:00Z', [{ exerciseId: 'row', sets: sets(50, 10) }]);
    expect(lastPerformance([empty, other, older], 'bench', 'kg', 'UTC')?.date).toBe('2026-10-20');
    expect(lastPerformance([empty, other], 'bench', 'kg', 'UTC')).toBeUndefined();
  });

  it('keeps bodyweight sets weightless, converts units and dates in the account time zone', () => {
    const late = workout('2026-10-24T03:00:00Z', [{ exerciseId: 'bench', sets: [{ weight: null, reps: 10 }, { weight: 100, reps: 5 }] }]);
    expect(lastPerformance([late], 'bench', 'lb', 'America/Edmonton')).toEqual({ date: '2026-10-23', sets: [{ weight: null, reps: 10 }, { weight: 220.5, reps: 5 }] });
  });
});

describe('program rotation and length', () => {
  const day = (id: string, sets = 3, archived = false) => ({ id, name: id, focus: '', archived, exercises: Array.from({ length: sets ? 1 : 0 }, () => ({ ...plan, sets })) });
  const program: TrainingProgram = { id: 'p', name: 'P', days: [day('a'), day('b'), day('old', 3, true)] };

  it('follows the newest workout of this program and ignores other programs and archived days', () => {
    const history = [
      workout('2026-10-22T18:00:00Z', [], { dayId: 'a' }),
      workout('2026-10-20T18:00:00Z', [], { dayId: 'b' }),
      workout('2026-10-23T18:00:00Z', [], { dayId: 'a', programId: 'other' }),
      workout('2026-10-23T19:00:00Z', [], { dayId: 'old' }),
    ];
    expect(nextProgramDay(program, history).id).toBe('b');
    expect(nextProgramDay(program, [history[1]]).id).toBe('a');
  });

  it('estimates sessions from sets and rest, at least ten minutes, averaged over active days', () => {
    expect(estimateDayMinutes(day('a'))).toBe(15);
    expect(estimateDayMinutes(day('empty', 0))).toBe(10);
    expect(estimateProgramMinutes({ id: 'p', name: 'P', days: [day('a'), day('b', 10), day('old', 10, true)] })).toBe(25);
  });
});

describe('weekly goal', () => {
  it('counts this week once the goal is met exactly, plus earlier weeks that met it', () => {
    const at = (date: string) => ({ endedAt: `${date}T18:00:00Z` });
    const history = ['2026-10-19', '2026-10-21', '2026-10-13', '2026-10-15', '2026-10-06', '2026-10-08', '2026-09-30'].map(at);
    expect(gymWeek(history, today, 'UTC', 2)).toMatchObject({ from: '2026-10-19', count: 2, streakWeeks: 3 });
    expect(gymWeek(history, today, 'UTC', 3)).toMatchObject({ count: 2, streakWeeks: 0 });
  });
});

describe('records and volume', () => {
  it('estimates a one-rep max only for loaded sets of twelve reps or fewer', () => {
    expect(estimatedOneRepMax({ weight: 90, reps: 12 })).toBeCloseTo(126);
    expect(estimatedOneRepMax({ weight: 90, reps: 13 })).toBeNull();
    expect(estimatedOneRepMax({ weight: 0, reps: 5 })).toBeNull();
    expect(estimatedOneRepMax({ weight: null, reps: 5 })).toBeNull();
  });

  it('reports a record only against an earlier loaded result that it beats', () => {
    const now = workout('2026-10-22T18:00:00Z', [{ exerciseId: 'bench', sets: sets(100, 5) }, { exerciseId: 'row', sets: sets(60, 5) }, { exerciseId: 'plank', sets: sets(null, 1) }]);
    const earlier = [
      workout('2026-10-15T18:00:00Z', [{ exerciseId: 'bench', sets: sets(200, 5) }], { unit: 'lb' }),
      workout('2026-10-16T18:00:00Z', [{ exerciseId: 'row', sets: sets(60, 5) }, { exerciseId: 'plank', sets: sets(null, 1) }]),
      workout('2026-10-22T18:00:00Z', [{ exerciseId: 'row', sets: sets(10, 1) }]),
    ];
    expect(personalBests(now, earlier)).toEqual(['bench']);
    expect(personalBests(now, [earlier[2]])).toEqual([]);
    expect(personalBests(now, [workout('2026-10-15T18:00:00Z', [{ exerciseId: 'bench', sets: sets(0, 5) }])])).toEqual([]);
  });

  it('adds up weight times reps and ignores bodyweight sets', () => {
    expect(workoutVolume([{ exerciseId: 'a', sets: [{ weight: 60.25, reps: 10 }, { weight: null, reps: 20 }] }, { exerciseId: 'b', sets: sets(20, 5) }])).toBe(703);
  });
});
