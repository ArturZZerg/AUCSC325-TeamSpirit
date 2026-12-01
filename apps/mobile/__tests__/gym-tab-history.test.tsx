import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import Gym from '../app/(tabs)/gym';
import { useAction, useGym } from '../src/features/queries';
import { importOpenGymBackup, pickOpenGymBackup } from '../src/services/opengym-import';
import { useGymWorkout } from '../src/store/gym-workout';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('../src/features/queries', () => ({ useAction: jest.fn(), useGym: jest.fn() }));
jest.mock('../src/features/today-clock', () => ({ useTodayClock: () => ({ date: '2026-10-23', resumeCount: 0 }) }));
jest.mock('../src/features/workout-auto-finish', () => ({ useWorkoutAutoFinish: () => undefined }));
jest.mock('../src/services/opengym-import', () => ({ pickOpenGymBackup: jest.fn(), importOpenGymBackup: jest.fn() }));
jest.mock('../src/services/cache', () => ({ readCache: jest.fn().mockResolvedValue(undefined), writeCache: jest.fn().mockResolvedValue(undefined), deleteCache: jest.fn().mockResolvedValue(undefined) }));
const session = { accessToken: 'token', user: { id: '10000000-0000-4000-8000-000000000001', timeZone: 'America/Edmonton' } };
jest.mock('../src/store/session', () => {
  const state = () => ({ session });
  return { useSessionStore: Object.assign((select: (value: unknown) => unknown) => select(state()), { getState: state }) };
});
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: jest.requireActual('react-native').View }));

const owner = JSON.stringify([session.user.id, 'token']);
const enrollment = { programId: 'upper-lower', unit: 'lb', weeklyTarget: 2, startedAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z' };
const workout = (id: string, endedAt: string, change: object = {}) => ({ id: `10000000-0000-4000-8000-0000000000${id}`, programId: 'upper-lower', dayId: 'upper-a',
  title: 'Upper A', unit: 'lb', note: null, startedAt: new Date(Date.parse(endedAt) - 3600_000).toISOString(), endedAt, createdAt: endedAt,
  exercises: [{ exerciseId: 'bench-press', sets: [{ weight: 135, reps: 8, rir: 2 }, { weight: null, reps: 10 }] }], ...change });
const refetch = jest.fn();
const show = (enrolled: object | null, workouts: object[] = [], programs: object[] = []) => jest.mocked(useGym).mockReturnValue({ data: {
  accountId: session.user.id, timeZone: 'America/Edmonton', capturedAt: '2026-10-23T18:00:00.000Z', enrollment: enrolled, workouts, programs, exercises: [], bodyWeights: [],
}, isLoading: false, refetch } as unknown as ReturnType<typeof useGym>);
const save = jest.fn();
const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));

beforeEach(() => {
  jest.clearAllMocks(); useGymWorkout.setState({ draft: null, restored: null, autoFinished: null });
  save.mockReset().mockResolvedValue({}); refetch.mockResolvedValue({});
  jest.mocked(useAction).mockReturnValue({ mutateAsync: save, isPending: false } as unknown as ReturnType<typeof useAction>);
});

it('shows recent workouts with their sets and note, and deletes one after confirming', async () => {
  show(enrollment, [workout('a1', '2026-10-22T18:00:00.000Z', { note: 'Felt strong' }), workout('a2', '2026-10-20T18:00:00.000Z')]);
  render(<Gym/>);
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByText('Weekly goal done. Anything extra is a bonus.')).toBeOnTheScreen();
  const first = screen.getAllByRole('button', { name: /^Upper A, / })[0];
  fireEvent.press(first);
  expect(first).toBeExpanded();
  expect(screen.getByText('“Felt strong”')).toBeOnTheScreen();
  expect(screen.getByText(/135 lb × 8 @2 RIR · 10 reps/)).toBeOnTheScreen();
  fireEvent.press(screen.getByText('Delete workout'));
  expect(screen.getByText('Delete this workout?')).toBeOnTheScreen();
  press('Keep workout');
  expect(screen.queryByText('Delete this workout?')).toBeNull();

  fireEvent.press(screen.getByText('Delete workout'));
  save.mockRejectedValueOnce(new Error('Offline.')).mockRejectedValueOnce('x');
  await act(async () => { fireEvent.press(screen.getAllByRole('button', { name: 'Delete workout' }).at(-1)!); });
  expect(screen.getByRole('alert')).toHaveTextContent('Offline.');
  await act(async () => { fireEvent.press(screen.getAllByRole('button', { name: 'Delete workout' }).at(-1)!); });
  expect(screen.getByRole('alert')).toHaveTextContent('Could not delete the workout. Please try again.');
  await act(async () => { fireEvent.press(screen.getAllByRole('button', { name: 'Delete workout' }).at(-1)!); });
  expect(save).toHaveBeenLastCalledWith({ path: '/gym/workouts/10000000-0000-4000-8000-0000000000a1', method: 'DELETE' });
  expect(screen.queryByText('Delete this workout?')).toBeNull();
  fireEvent.press(first);
  expect(first).not.toBeExpanded();
});

it('shows a deleting state while the request is in flight', () => {
  jest.mocked(useAction).mockReturnValue({ mutateAsync: save, isPending: true } as unknown as ReturnType<typeof useAction>);
  show(enrollment, [workout('a1', '2026-10-22T18:00:00.000Z')]);
  render(<Gym/>);
  fireEvent.press(screen.getByRole('button', { name: /^Upper A, / }));
  fireEvent.press(screen.getByText('Delete workout'));
  expect(screen.getByRole('button', { name: 'Deleting…' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Keep workout' })).toBeDisabled();
});

it('lets the student pick a different day and open progress or program settings', async () => {
  show(enrollment);
  render(<Gym/>);
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByText('Your first workout starts the story.')).toBeOnTheScreen();
  expect(screen.getByText('A fresh week. One workout gets you moving.')).toBeOnTheScreen();
  fireEvent.press(screen.getByText('Do a different day'));
  expect(screen.getByRole('button', { name: 'Start Lower B' })).toBeOnTheScreen();
  fireEvent.press(screen.getByText('Hide other days'));
  expect(screen.queryByRole('button', { name: 'Start Lower B' })).toBeNull();
  fireEvent.press(screen.getByText('Do a different day'));
  await act(async () => { press('Start Lower B'); });
  expect(useGymWorkout.getState().draft).toMatchObject({ dayId: 'lower-b' });
  press('Open progress: records, body weight and training calendar');
  expect(router.push).toHaveBeenCalledWith('/gym-stats');
  press('View program & settings');
  expect(router.push).toHaveBeenCalledWith({ pathname: '/gym-program', params: { id: 'upper-lower' } });
  press('Resume Lower B');
  expect(router.push).toHaveBeenLastCalledWith('/workout');
});

it('offers to resume instead of replacing an unfinished workout', async () => {
  show(enrollment);
  render(<Gym/>);
  await act(async () => { press('Start Upper A'); });
  await act(async () => { press('Start Upper A'); });
  press('Resume current workout');
  expect(screen.queryByText('Start a new workout?')).toBeNull();
  expect(router.push).toHaveBeenLastCalledWith('/workout');
});

it('explains an automatically finished workout and can dismiss the note', async () => {
  show(enrollment);
  useGymWorkout.setState({ autoFinished: { owner, title: 'Upper A', workout: null } });
  const view = render(<Gym/>);
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByText('Upper A ended after 30 minutes without activity. No sets were ticked, so nothing was saved.')).toBeOnTheScreen();
  await act(async () => { useGymWorkout.setState({ autoFinished: { owner, title: 'Upper A', workout: workout('a1', '2026-10-22T18:00:00.000Z') as never } }); });
  view.rerender(<Gym/>);
  expect(screen.getByText('Upper A was saved automatically after 30 minutes without activity.')).toBeOnTheScreen();
  await act(async () => { press('Dismiss'); });
  expect(screen.queryByText(/without activity/)).toBeNull();
});

it('lists own programs and imports an openGym backup', async () => {
  const mine = { id: '10000000-0000-4000-8000-0000000000c1', name: 'My Split', createdAt: '2026-10-23T00:00:00.000Z', updatedAt: '2026-10-23T00:00:00.000Z',
    days: [{ id: 'a', name: 'A', focus: '', exercises: [{ exerciseId: 'back-squat', sets: 3, repMin: 5, repMax: 8, restSeconds: 180 }] }] };
  show(null, [], [mine]);
  jest.mocked(pickOpenGymBackup).mockResolvedValueOnce(undefined).mockResolvedValueOnce('{}').mockResolvedValueOnce('{}').mockResolvedValueOnce('{}');
  jest.mocked(importOpenGymBackup).mockResolvedValueOnce({ workouts: 4, exercises: 3, bodyWeights: 2, skipped: 1 } as never)
    .mockResolvedValueOnce({ workouts: 1, exercises: 1, bodyWeights: 0, skipped: 0 } as never).mockRejectedValueOnce('x');
  render(<Gym/>);
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByText('1 days · 1 exercises')).toBeOnTheScreen();
  press('Open My Split');
  expect(router.push).toHaveBeenCalledWith({ pathname: '/gym-program', params: { id: mine.id } });
  press('Create a program');
  expect(router.push).toHaveBeenCalledWith('/program-editor');

  await act(async () => { press('Import from openGym'); });
  expect(importOpenGymBackup).not.toHaveBeenCalled();
  await act(async () => { press('Import from openGym'); });
  expect(screen.getByText('Imported 4 workouts, 3 exercises and 2 body-weight entries (1 cardio or empty entries skipped).')).toBeOnTheScreen();
  expect(refetch).toHaveBeenCalled();
  await act(async () => { press('Import from openGym'); });
  expect(screen.getByText('Imported 1 workouts, 1 exercises and 0 body-weight entries.')).toBeOnTheScreen();
  await act(async () => { press('Import from openGym'); });
  expect(screen.getByRole('alert')).toHaveTextContent('Could not import the backup.');
});

it('suggests building an own program when there is none yet', async () => {
  show(null);
  render(<Gym/>);
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByText('Build your own split, or customize any program below.')).toBeOnTheScreen();
});
