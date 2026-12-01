import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { GymExercise } from '@campusflow/domain';
import { ExercisePicker } from '../src/features/exercise-picker';
import { useAction } from '../src/features/queries';

jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('../src/features/queries', () => ({ useAction: jest.fn() }));
jest.mock('../src/features/exercise-media', () => ({ ExerciseThumb: () => null }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: jest.requireActual('react-native').View }));

const save = jest.fn();
const roller: GymExercise = { id: '10000000-0000-4000-8000-0000000000e1', name: 'Wrist roller', equipment: 'other', load: 'external', muscles: ['forearms'], cue: '' };
const saved = (body: object) => ({ id: '10000000-0000-4000-8000-0000000000e2', createdAt: '2026-10-23T00:00:00.000Z', updatedAt: '2026-10-23T00:00:00.000Z', ...body });
const pick = jest.fn(), close = jest.fn();
const open = (props: Partial<Parameters<typeof ExercisePicker>[0]> = {}) =>
  render(<ExercisePicker own={[roller]} onPick={pick} onClose={close} {...props}/>);

beforeEach(() => {
  jest.clearAllMocks();
  save.mockReset().mockImplementation(async ({ body }) => saved(body));
  jest.mocked(useAction).mockReturnValue({ mutateAsync: save, isPending: false } as unknown as ReturnType<typeof useAction>);
});

it('searches exercises, marks own ones and returns the chosen exercise', () => {
  open({ title: 'Swap exercise' });
  expect(screen.getByRole('header', { name: 'Swap exercise' })).toBeOnTheScreen();
  fireEvent.changeText(screen.getByLabelText('Search exercises'), 'wrist roller');
  const mine = screen.getByRole('button', { name: 'Choose Wrist roller' });
  expect(within(mine).getByText('Yours')).toBeOnTheScreen();
  expect(within(mine).getByText('Other · Forearms')).toBeOnTheScreen();
  fireEvent.press(mine);
  expect(pick).toHaveBeenCalledWith(roller);
});

it('leaves out excluded exercises and says when nothing matches', () => {
  open({ exclude: [roller.id] });
  fireEvent.changeText(screen.getByLabelText('Search exercises'), 'wrist roller');
  expect(screen.queryByRole('button', { name: 'Choose Wrist roller' })).toBeNull();
  fireEvent.changeText(screen.getByLabelText('Search exercises'), 'zzqx unknown move');
  expect(screen.getByText('No exercise matches. Try fewer words or create your own.')).toBeOnTheScreen();
});

it('filters by muscle and equipment, and a second tap clears the filter', () => {
  open();
  const calves = screen.getAllByRole('checkbox', { name: 'Calves' })[0];
  fireEvent.press(calves);
  expect(calves).toBeChecked();
  expect(screen.getAllByText(/Calves/).length).toBeGreaterThan(1);
  const cable = screen.getAllByRole('checkbox', { name: 'Cable' })[0];
  fireEvent.press(cable);
  expect(cable).toBeChecked();
  fireEvent.press(calves); fireEvent.press(cable);
  expect(calves).not.toBeChecked(); expect(cable).not.toBeChecked();
  fireEvent.press(screen.getByRole('button', { name: 'Close' }));
  expect(close).toHaveBeenCalled();
});

it('creates an own exercise from the search text and picks it', async () => {
  open();
  fireEvent.changeText(screen.getByLabelText('Search exercises'), '  Sled push ');
  fireEvent.press(screen.getByText('Create your own exercise “Sled push”'));
  expect(screen.getByRole('header', { name: 'New exercise' })).toBeOnTheScreen();
  expect(screen.getByLabelText('Name')).toHaveDisplayValue('Sled push');
  fireEvent.press(screen.getByRole('checkbox', { name: 'Bodyweight' }));
  expect(screen.getByRole('checkbox', { name: 'Bodyweight + optional weight' })).toBeChecked();
  fireEvent.press(screen.getByRole('checkbox', { name: 'Bodyweight only' }));
  fireEvent.press(screen.getByRole('checkbox', { name: 'Quads' }));
  fireEvent.press(screen.getByRole('checkbox', { name: 'Glutes' }));
  fireEvent.press(screen.getByRole('checkbox', { name: 'Glutes' }));
  fireEvent.changeText(screen.getByLabelText('Technique note (optional)'), '  Drive low.  ');
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Save exercise' })); });
  expect(save).toHaveBeenCalledWith({ path: '/gym/exercises', body: { name: 'Sled push', equipment: 'bodyweight', load: 'bodyweight', muscles: ['quads'], note: 'Drive low.', mediaId: null } });
  expect(pick).toHaveBeenCalledWith({ id: '10000000-0000-4000-8000-0000000000e2', name: 'Sled push', equipment: 'bodyweight', load: 'bodyweight', muscles: ['quads'], cue: 'Drive low.' });
});

it('explains what is missing before saving, and shows a failed save', async () => {
  open();
  fireEvent.press(screen.getByText('Create your own exercise'));
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Save exercise' })); });
  expect(screen.getByRole('alert')).toHaveTextContent('Name the exercise.');
  fireEvent.changeText(screen.getByLabelText('Name'), 'Farmer carry');
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Save exercise' })); });
  expect(screen.getByRole('alert')).toHaveTextContent('Choose at least one muscle.');
  fireEvent.press(screen.getByRole('checkbox', { name: 'Forearms' }));
  save.mockRejectedValueOnce(new Error('Offline.')).mockRejectedValueOnce('x');
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Save exercise' })); });
  expect(screen.getByRole('alert')).toHaveTextContent('Offline.');
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Save exercise' })); });
  expect(screen.getByRole('alert')).toHaveTextContent('Could not save the exercise.');
  expect(pick).not.toHaveBeenCalled();
  fireEvent.press(screen.getByRole('button', { name: 'Close' }));
  expect(screen.getByRole('header', { name: 'Add exercise' })).toBeOnTheScreen();
  expect(close).not.toHaveBeenCalled();
});

it('shows the saving state', () => {
  jest.mocked(useAction).mockReturnValue({ mutateAsync: save, isPending: true } as unknown as ReturnType<typeof useAction>);
  open();
  fireEvent.press(screen.getByText('Create your own exercise'));
  expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
});
