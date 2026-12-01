import type { DraftExercise, GymDraft } from '../src/features/gym';
import { deleteCache, readCache, writeCache } from '../src/services/cache';
import { gymOwner, useGymWorkout } from '../src/store/gym-workout';

// The workout in progress lives only on the device (ADR 020). These tests cover the
// draft's edits, its limits and the account guard that keeps one student's draft
// away from another account on the same phone.
jest.mock('../src/services/cache', () => ({ readCache: jest.fn(), writeCache: jest.fn(), deleteCache: jest.fn() }));
const account = '10000000-0000-4000-8000-000000000001';
let mockSession: { accessToken: string; user: { id: string } } | null = { accessToken: 'token', user: { id: account } };
jest.mock('../src/store/session', () => ({ useSessionStore: { getState: () => ({ session: mockSession }) } }));

const owner = JSON.stringify([account, 'token']);
const entry = (exerciseId: string, sets = [{ weight: '50', reps: '8', done: false }]): DraftExercise =>
  ({ exerciseId, prescription: { exerciseId, sets: 3, repMin: 6, repMax: 10, restSeconds: 120 }, sets });
const draft = (change: Partial<GymDraft> = {}): GymDraft => ({ owner, requestKey: 'workout-key-1', programId: 'upper-lower', dayId: 'upper-a', title: 'Upper A',
  unit: 'kg', startedAt: '2026-10-23T18:00:00.000Z', note: '', exercises: [entry('bench-press')], ...change });
const state = () => useGymWorkout.getState();

beforeEach(() => {
  jest.clearAllMocks();
  mockSession = { accessToken: 'token', user: { id: account } };
  jest.mocked(writeCache).mockResolvedValue(undefined as never); jest.mocked(deleteCache).mockResolvedValue(undefined as never);
  useGymWorkout.setState({ draft: null, restored: null, autoFinished: null });
});

it('names the owner by account and token, and has none when signed out', () => {
  expect(gymOwner(mockSession as never)).toBe(owner);
  expect(gymOwner(null)).toBeNull();
});

it('starts a draft for the signed-in account and mirrors it to the device cache', () => {
  state().setAutoFinished({ owner, title: 'Old', workout: null });
  state().start(draft());
  expect(state()).toMatchObject({ draft: { title: 'Upper A' }, restored: owner, autoFinished: null });
  expect(writeCache).toHaveBeenCalledWith(account, 'gymDraft', draft(), expect.any(Function));
});

it('ignores a draft started for another session', () => {
  state().start(draft({ owner: JSON.stringify([account, 'old-token']) }));
  expect(state().draft).toBeNull();
  expect(writeCache).not.toHaveBeenCalled();
});

it('edits sets: ticks one, copies the last set, removes down to one and caps at twenty', () => {
  state().start(draft());
  state().updateSet(0, 0, { done: true, reps: '9' });
  expect(state().draft!.exercises[0].sets).toEqual([{ weight: '50', reps: '9', done: true }]);
  expect(state().draft!.lastActivityAt).toEqual(expect.any(String));
  state().addSet(0);
  expect(state().draft!.exercises[0].sets[1]).toEqual({ weight: '50', reps: '9', done: false });
  state().removeSet(0); state().removeSet(0);
  expect(state().draft!.exercises[0].sets).toHaveLength(1);
  for (let i = 0; i < 25; i++) state().addSet(0);
  expect(state().draft!.exercises[0].sets).toHaveLength(20);
});

it('adds a first set with empty values when an exercise has none', () => {
  state().start(draft({ exercises: [entry('plank', [])] }));
  state().addSet(0);
  expect(state().draft!.exercises[0].sets).toEqual([{ weight: '', reps: '', done: false }]);
});

it('adds, swaps and removes exercises without duplicates, up to thirty', () => {
  state().start(draft());
  state().addExercise(entry('bench-press'));
  expect(state().draft!.exercises).toHaveLength(1);
  state().addExercise(entry('row'));
  state().replaceExercise(1, entry('bench-press'));
  expect(state().draft!.exercises.map(item => item.exerciseId)).toEqual(['bench-press', 'row']);
  state().replaceExercise(1, entry('pull-up'));
  state().replaceExercise(1, entry('pull-up'));
  expect(state().draft!.exercises.map(item => item.exerciseId)).toEqual(['bench-press', 'pull-up']);
  state().removeExercise(0);
  expect(state().draft!.exercises.map(item => item.exerciseId)).toEqual(['pull-up']);
  for (let i = 0; i < 40; i++) state().addExercise(entry(`move-${i}`));
  expect(state().draft!.exercises).toHaveLength(30);
});

it('keeps notes to 1000 characters', () => {
  state().start(draft());
  state().setNote('x'.repeat(1200));
  expect(state().draft!.note).toHaveLength(1000);
});

it('ignores edits once the session has changed, and when there is no draft', () => {
  state().addSet(0);
  expect(state().draft).toBeNull();
  state().start(draft());
  mockSession = { accessToken: 'new-token', user: { id: account } };
  state().setNote('late');
  expect(state().draft!.note).toBe('');
});

it('discards the draft and clears the cache', () => {
  state().discard();
  expect(deleteCache).not.toHaveBeenCalled();
  state().start(draft());
  state().discard();
  expect(state().draft).toBeNull();
  expect(deleteCache).toHaveBeenCalledWith(account, 'gymDraft', expect.any(Function));
});

it('restores a cached draft under the current token, once', async () => {
  jest.mocked(readCache).mockResolvedValue(draft({ owner: JSON.stringify([account, 'older-token']) }));
  await state().restore(owner);
  expect(state()).toMatchObject({ restored: owner, draft: { owner, title: 'Upper A' } });
  await state().restore(owner);
  expect(readCache).toHaveBeenCalledTimes(1);
});

it('keeps a draft already in memory instead of reading the cache', async () => {
  useGymWorkout.setState({ draft: draft() });
  await state().restore(owner);
  expect(readCache).not.toHaveBeenCalled();
  expect(state().restored).toBe(owner);
});

it('never restores another account’s draft, a damaged one, or into a signed-out session', async () => {
  jest.mocked(readCache).mockResolvedValueOnce(draft({ owner: JSON.stringify(['10000000-0000-4000-8000-000000000002', 'token']) }));
  await state().restore(owner);
  expect(state()).toMatchObject({ restored: owner, draft: null });

  useGymWorkout.setState({ restored: null });
  jest.mocked(readCache).mockRejectedValueOnce(new Error('disk'));
  await state().restore(owner);
  expect(state().draft).toBeNull();

  useGymWorkout.setState({ restored: null });
  mockSession = null;
  jest.mocked(readCache).mockResolvedValueOnce(draft());
  await state().restore(owner);
  expect(state().restored).toBeNull();
});
