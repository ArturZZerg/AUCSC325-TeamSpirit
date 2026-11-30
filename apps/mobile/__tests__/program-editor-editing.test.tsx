import { act, fireEvent, render, screen } from '@testing-library/react-native';
import ProgramEditor from '../app/program-editor';
import { useAction, useGym } from '../src/features/queries';

const mockReplace = jest.fn(); let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({ useRouter: () => ({ replace: mockReplace, push: jest.fn() }), useLocalSearchParams: () => mockParams }));
jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('../src/features/queries', () => ({ useAction: jest.fn(), useGym: jest.fn() }));
jest.mock('../src/features/exercise-media', () => ({ ExerciseThumb: () => null }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: jest.requireActual('react-native').View }));
// The picker has its own tests; here it only hands back one exercise or closes.
jest.mock('../src/features/exercise-picker', () => {
  const { Pressable, Text, View } = jest.requireActual('react-native');
  return { ExercisePicker: ({ title, onPick, onClose }: { title: string; onPick(value: object): void; onClose(): void }) => <View>
    <Text>{title}</Text>
    <Pressable accessibilityRole="button" onPress={() => onPick({ id: 'own-carry', name: 'Farmer carry', equipment: 'dumbbell', load: 'external', muscles: ['forearms'], cue: '' })}><Text>Pick farmer carry</Text></Pressable>
    <Pressable accessibilityRole="button" onPress={onClose}><Text>Close picker</Text></Pressable>
  </View> };
});

const save = jest.fn();
const programId = '10000000-0000-4000-8000-0000000000c1';
const own = { id: programId, name: 'Mine', createdAt: '2026-10-23T00:00:00.000Z', updatedAt: '2026-10-23T00:00:00.000Z',
  days: [{ id: 'a', name: 'A', focus: '', exercises: [{ exerciseId: 'back-squat', sets: 3, repMin: 5, repMax: 8, restSeconds: 180 }] }] };
const gym = (data: object | undefined, isLoading = false) => jest.mocked(useGym).mockReturnValue({ data, isLoading } as unknown as ReturnType<typeof useGym>);
const lastBody = () => save.mock.calls[save.mock.calls.length - 1][0];
const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));

beforeEach(() => {
  jest.clearAllMocks(); mockParams = {};
  save.mockReset().mockImplementation(async ({ body }) => ({ ...own, ...body }));
  jest.mocked(useAction).mockReturnValue({ mutateAsync: save, isPending: false } as unknown as ReturnType<typeof useAction>);
  gym({ exercises: [], programs: [own], workouts: [], bodyWeights: [], enrollment: null });
});

it('names, adds, reorders, archives and deletes days', async () => {
  render(<ProgramEditor/>);
  expect(screen.getByText('NEW PROGRAM')).toBeOnTheScreen();
  fireEvent.changeText(screen.getByLabelText('Program name'), '  Split  ');
  press('Add a day'); press('Add a day');
  const names = screen.getAllByLabelText('Day name');
  fireEvent.changeText(names[1], 'Pull');
  fireEvent.changeText(screen.getAllByLabelText('Focus (optional)')[1], 'Back');
  expect(screen.getByRole('button', { name: 'Move Day 1 up' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Move Day 3 down' })).toBeDisabled();
  press('Move Pull up');
  press('Move Day 1 down'); press('Move Day 1 up');
  press('Archive Day 3');
  expect(screen.getByText('ARCHIVED')).toBeOnTheScreen();
  press('Restore Day 3'); press('Archive Day 3');
  press('Delete Day 3');
  await act(async () => { press('Save program'); });
  expect(lastBody()).toMatchObject({ path: '/gym/programs', method: 'POST', body: { name: 'Split', days: [{ name: 'Pull', focus: 'Back' }, { name: 'Day 1' }] } });
  expect(lastBody().body.days[1].archived).toBeUndefined();
  expect(mockReplace).toHaveBeenCalledWith({ pathname: '/gym-program', params: { id: programId } });
});

it('tunes an exercise prescription within its limits and keeps a note', async () => {
  mockParams = { id: programId };
  render(<ProgramEditor/>);
  expect(screen.getByText('EDIT PROGRAM')).toBeOnTheScreen();
  press('Edit Barbell back squat');
  expect(screen.getByRole('button', { name: 'Edit Barbell back squat' })).toBeExpanded();
  press('Increase Sets'); press('Decrease Reps from'); press('Increase Reps to'); press('Decrease Rest'); press('Increase Rest'); press('Increase Rest');
  expect(screen.getByLabelText('Rest 3:15')).toBeOnTheScreen();
  for (let i = 0; i < 5; i++) press('Increase Reps from');
  expect(screen.getByRole('button', { name: 'Increase Reps from' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Decrease Reps to' })).toBeDisabled();
  fireEvent.changeText(screen.getByLabelText('Note for this day (optional)'), 'Pause at the bottom');
  await act(async () => { press('Save program'); });
  expect(lastBody()).toMatchObject({ path: `/gym/programs/${programId}`, method: 'PUT' });
  expect(lastBody().body.days[0].exercises[0]).toEqual({ exerciseId: 'back-squat', sets: 4, repMin: 9, repMax: 9, restSeconds: 195, note: 'Pause at the bottom' });
  fireEvent.changeText(screen.getByLabelText('Note for this day (optional)'), '');
  await act(async () => { press('Save program'); });
  expect(lastBody().body.days[0].exercises[0].note).toBeNull();
  press('Edit Barbell back squat');
  expect(screen.queryByLabelText('Note for this day (optional)')).toBeNull();
});

it('adds, orders, swaps and removes exercises with the picker', async () => {
  mockParams = { id: programId };
  render(<ProgramEditor/>);
  press('Add exercise');
  expect(screen.getAllByText('Add exercise')).toHaveLength(2);
  press('Close picker');
  expect(screen.queryByText('Pick farmer carry')).toBeNull();
  press('Add exercise'); press('Pick farmer carry');
  expect(screen.getByRole('button', { name: 'Edit Farmer carry' })).toBeOnTheScreen();
  press('Edit Farmer carry');
  expect(screen.getByText('Swap')).toBeOnTheScreen();
  fireEvent.press(screen.getByText('Move down'));
  fireEvent.press(screen.getByText('Move up'));
  await act(async () => { press('Save program'); });
  expect(lastBody().body.days[0].exercises.map((item: { exerciseId: string }) => item.exerciseId)).toEqual(['own-carry', 'back-squat']);
  expect(lastBody().body.days[0].exercises[0]).toMatchObject({ sets: 3, repMin: 8, repMax: 12, restSeconds: 90 });
  press('Edit Farmer carry');
  fireEvent.press(screen.getByText('Swap'));
  expect(screen.getByText('Swap exercise')).toBeOnTheScreen();
  press('Pick farmer carry');
  fireEvent.press(screen.getByText('Remove'));
  await act(async () => { press('Save program'); });
  expect(lastBody().body.days[0].exercises.map((item: { exerciseId: string }) => item.exerciseId)).toEqual(['back-squat']);
});

it('shows a failed save and asks before deleting a program', async () => {
  mockParams = { id: programId };
  save.mockRejectedValueOnce(new Error('Server is busy.')).mockRejectedValueOnce('x');
  render(<ProgramEditor/>);
  await act(async () => { press('Save program'); });
  expect(screen.getByRole('alert')).toHaveTextContent('Server is busy.');
  await act(async () => { press('Save program'); });
  expect(screen.getByRole('alert')).toHaveTextContent('Could not save the program.');

  press('Delete program');
  expect(screen.getByText('Delete this program?')).toBeOnTheScreen();
  press('Keep program');
  expect(screen.queryByText('Delete this program?')).toBeNull();
  save.mockRejectedValueOnce(new Error('Still in use.')).mockRejectedValueOnce('x');
  press('Delete program');
  await act(async () => { fireEvent.press(screen.getAllByRole('button', { name: 'Delete program' })[1]); });
  expect(screen.getByRole('alert')).toHaveTextContent('Still in use.');
  press('Delete program');
  await act(async () => { fireEvent.press(screen.getAllByRole('button', { name: 'Delete program' })[1]); });
  expect(screen.getByRole('alert')).toHaveTextContent('Could not delete the program.');
  press('Delete program');
  await act(async () => { fireEvent.press(screen.getAllByRole('button', { name: 'Delete program' })[1]); });
  expect(lastBody()).toEqual({ path: `/gym/programs/${programId}`, method: 'DELETE' });
  expect(mockReplace).toHaveBeenCalledWith('/gym');
});

it('shows pending states and an unavailable program', () => {
  jest.mocked(useAction).mockReturnValue({ mutateAsync: save, isPending: true } as unknown as ReturnType<typeof useAction>);
  mockParams = { id: programId };
  const view = render(<ProgramEditor/>);
  expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  mockParams = { id: 'missing' }; gym(undefined, true); view.rerender(<ProgramEditor/>);
  expect(screen.getByText('Loading your program…')).toBeOnTheScreen();
  gym({ exercises: [], programs: [], workouts: [], bodyWeights: [], enrollment: null }); view.rerender(<ProgramEditor/>);
  expect(screen.getByText('This program is not available.')).toBeOnTheScreen();
  press('Back to gym');
  expect(mockReplace).toHaveBeenCalledWith('/gym');
});
