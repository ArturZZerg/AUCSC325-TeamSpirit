import { act, fireEvent, render, screen } from '@testing-library/react-native';
import GymProgramScreen from '../app/gym-program';
import { useAction, useGym } from '../src/features/queries';

const mockReplace = jest.fn(), mockPush = jest.fn(); let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({ useRouter: () => ({ replace: mockReplace, push: mockPush }), useLocalSearchParams: () => mockParams }));
jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('../src/features/queries', () => ({ useAction: jest.fn(), useGym: jest.fn() }));
jest.mock('../src/features/exercise-media', () => ({ ExerciseThumb: () => null, ExerciseAnimation: () => null }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: jest.requireActual('react-native').View }));

const save = jest.fn();
const own = { id: '10000000-0000-4000-8000-0000000000c1', name: 'My Split', createdAt: '2026-10-23T00:00:00.000Z', updatedAt: '2026-10-23T00:00:00.000Z',
  days: [
    { id: 'a', name: 'Legs', focus: 'Squat day', exercises: [{ exerciseId: 'back-squat', sets: 3, repMin: 5, repMax: 5, restSeconds: 180, note: 'Brace hard.' }] },
    { id: 'b', name: 'Empty day', focus: '', exercises: [] },
  ] };
const enrolled = (programId: string, extra: object = {}) => ({ programId, unit: 'kg', weeklyTarget: 3, trackRir: true, startedAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z', ...extra });
const gym = (data: object | undefined, isLoading = false) => jest.mocked(useGym).mockReturnValue({ data, isLoading } as unknown as ReturnType<typeof useGym>);
const overview = (enrollment: object | null = null) => ({ exercises: [], programs: [own], workouts: [], bodyWeights: [], enrollment });

beforeEach(() => {
  jest.clearAllMocks(); mockParams = {};
  save.mockReset().mockResolvedValue({});
  jest.mocked(useAction).mockReturnValue({ mutateAsync: save, isPending: false } as unknown as ReturnType<typeof useAction>);
});

it('presents a built-in program and starts it with the chosen unit, goal and effort tracking', async () => {
  mockParams = { id: 'upper-lower' }; gym(overview());
  render(<GymProgramScreen/>);
  expect(screen.getByRole('header', { name: 'Upper / Lower Split' })).toBeOnTheScreen();
  expect(screen.getByText('4 days')).toBeOnTheScreen();
  expect(screen.getByText(/Suggested schedule: Mon · Tue · Thu · Fri\./)).toBeOnTheScreen();
  expect(screen.getByText('Good to know')).toBeOnTheScreen();

  fireEvent.press(screen.getByRole('radio', { name: 'Kilograms' }));
  fireEvent.press(screen.getByRole('button', { name: 'More workouts per week' }));
  fireEvent(screen.getByLabelText('Track effort (RIR)'), 'valueChange', true);
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Start this program' })); });
  expect(save).toHaveBeenCalledWith({ path: '/gym/enrollment', method: 'PUT', body: { programId: 'upper-lower', unit: 'kg', weeklyTarget: 5, trackRir: true } });
  expect(mockReplace).toHaveBeenCalledWith('/gym');
});

it('keeps the weekly goal between one and seven workouts', () => {
  mockParams = { id: 'upper-lower' }; gym(overview());
  render(<GymProgramScreen/>);
  const fewer = screen.getByRole('button', { name: 'Fewer workouts per week' }), more = screen.getByRole('button', { name: 'More workouts per week' });
  for (let i = 0; i < 6; i++) fireEvent.press(fewer);
  expect(screen.getByText('1 workout / week')).toBeOnTheScreen();
  expect(fewer).toBeDisabled();
  for (let i = 0; i < 9; i++) fireEvent.press(more);
  expect(screen.getByText('7 workouts / week')).toBeOnTheScreen();
  expect(more).toBeDisabled();
});

it('expands an exercise to show its cue and rest time', () => {
  mockParams = { id: own.id }; gym(overview());
  render(<GymProgramScreen/>);
  expect(screen.getByText('YOUR PROGRAM')).toBeOnTheScreen();
  expect(screen.getByText('Squat day')).toBeOnTheScreen();
  expect(screen.getByText('No exercises yet. Edit the program to add some.')).toBeOnTheScreen();
  const squat = screen.getByRole('button', { name: /sets of 5 to 5$/ });
  expect(screen.getByText('3 × 5')).toBeOnTheScreen();
  fireEvent.press(squat);
  expect(squat).toBeExpanded();
  expect(screen.getByText(/^Brace hard\..*Rest 3:00 between sets\.$/)).toBeOnTheScreen();
  fireEvent.press(squat);
  expect(squat).not.toBeExpanded();
  fireEvent.press(screen.getByRole('button', { name: 'Edit program' }));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/program-editor', params: { id: own.id } });
});

it('offers to customize a built-in program as an own copy', () => {
  mockParams = { id: 'upper-lower' }; gym(overview());
  render(<GymProgramScreen/>);
  fireEvent.press(screen.getByRole('button', { name: 'Customize as my own program' }));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/program-editor', params: { from: 'upper-lower' } });
});

it('saves the settings of the current program or stops following it', async () => {
  mockParams = { id: 'upper-lower' }; gym(overview(enrolled('upper-lower')));
  render(<GymProgramScreen/>);
  expect(screen.getByText('Your settings')).toBeOnTheScreen();
  expect(screen.getByRole('radio', { name: 'Kilograms' })).toBeChecked();
  expect(screen.getByText('3 workouts / week')).toBeOnTheScreen();
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Save settings' })); });
  expect(save).toHaveBeenLastCalledWith({ path: '/gym/enrollment', method: 'PUT', body: { programId: 'upper-lower', unit: 'kg', weeklyTarget: 3, trackRir: true } });
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Stop following this program' })); });
  expect(save).toHaveBeenLastCalledWith({ path: '/gym/enrollment', method: 'DELETE' });
});

it('explains a switch that keeps history, and shows a failed save', async () => {
  mockParams = { id: 'upper-lower' }; gym(overview(enrolled(own.id)));
  save.mockRejectedValueOnce(new Error('Server is busy.')).mockRejectedValueOnce('nope');
  render(<GymProgramScreen/>);
  expect(screen.getByText('Your workout history stays. Only the upcoming plan changes.')).toBeOnTheScreen();
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Switch to this program' })); });
  expect(screen.getByRole('alert')).toHaveTextContent('Server is busy.');
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Switch to this program' })); });
  expect(screen.getByRole('alert')).toHaveTextContent('Could not save. Please try again.');
  expect(mockReplace).not.toHaveBeenCalled();
});

it('shows a saving state and disables the buttons while a change is in flight', () => {
  mockParams = { id: 'upper-lower' }; gym(overview(enrolled('upper-lower')));
  jest.mocked(useAction).mockReturnValue({ mutateAsync: save, isPending: true } as unknown as ReturnType<typeof useAction>);
  render(<GymProgramScreen/>);
  expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Stop following this program' })).toBeDisabled();
});

it('waits for the gym profile before a program can be started', () => {
  mockParams = { id: 'upper-lower' };
  gym(undefined, true);
  const view = render(<GymProgramScreen/>);
  expect(screen.getByText('Loading your gym profile…')).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: 'Start this program' })).toBeDisabled();
  gym(undefined, false); view.rerender(<GymProgramScreen/>);
  expect(screen.getByText('Connect to choose a program.')).toBeOnTheScreen();
});

it('explains a missing program and leads back to browsing', () => {
  mockParams = { id: 'no-such-program' }; gym(undefined, true);
  const view = render(<GymProgramScreen/>);
  expect(screen.getByText('Loading your program…')).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Browse programs' })).toBeNull();
  gym(overview()); view.rerender(<GymProgramScreen/>);
  expect(screen.getByText('This program is not available.')).toBeOnTheScreen();
  fireEvent.press(screen.getByRole('button', { name: 'Browse programs' }));
  expect(mockReplace).toHaveBeenCalledWith('/gym');
});
