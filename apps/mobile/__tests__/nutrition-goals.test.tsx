import { act, fireEvent, render, screen } from '@testing-library/react-native';
import NutritionGoalsScreen from '../app/nutrition-goals';
import { useAction, useNutritionDay } from '../src/features/queries';

const mockReplace = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ replace: mockReplace, push: jest.fn() }) }));
jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('../src/features/queries', () => ({ useAction: jest.fn(), useNutritionDay: jest.fn() }));
jest.mock('../src/features/today-clock', () => ({ useTodayClock: () => ({ date: '2026-10-23', resumeCount: 0 }) }));
jest.mock('../src/store/session', () => ({ useSessionStore: (select: (state: unknown) => unknown) => select({ session: { user: { timeZone: 'America/Edmonton' } } }) }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: jest.requireActual('react-native').View }));

const save = jest.fn();
const profile = { sex: 'female' as const, birthYear: 2000, heightCm: 165, activity: 'light' as const, goal: 'lose' as const, overrides: { protein: 150 }, diningHall: 'auto' as const };
const day = (change: object = {}) => ({ data: { accountId: '10000000-0000-4000-8000-000000000001', timeZone: 'America/Edmonton', date: '2026-10-23',
  capturedAt: '2026-10-23T15:00:00.000Z', profile, latestWeightKg: 60, diningAvailable: true, entries: [], recent: [], ...change } });
const show = (value: object) => jest.mocked(useNutritionDay).mockReturnValue(value as unknown as ReturnType<typeof useNutritionDay>);

beforeEach(() => {
  jest.clearAllMocks();
  save.mockReset().mockResolvedValue({});
  jest.mocked(useAction).mockReturnValue({ mutateAsync: save, isPending: false } as unknown as ReturnType<typeof useAction>);
});

it('waits for the day before showing the form', () => {
  show({ data: undefined });
  render(<NutritionGoalsScreen/>);
  expect(screen.getByText('Loading your settings…')).toBeOnTheScreen();
});

it('previews calculated targets next to the saved custom ones, and saves changes', async () => {
  show(day());
  render(<NutritionGoalsScreen/>);
  expect(screen.getByText('Weight: 60 kg from your latest weigh-in.')).toBeOnTheScreen();
  expect(screen.getByText(/it is on for you now/)).toBeOnTheScreen();
  expect(screen.getByRole('radio', { name: 'Female' })).toBeChecked();
  expect(screen.getByLabelText('Custom Protein g')).toHaveDisplayValue('150');
  expect(screen.getByLabelText('Custom Calories').props.placeholder).toBe('1570');

  fireEvent.press(screen.getByRole('radio', { name: 'Build muscle' }));
  fireEvent.press(screen.getByRole('radio', { name: 'Active: 5–6 a week' }));
  fireEvent.press(screen.getByRole('radio', { name: 'Hide' }));
  fireEvent.changeText(screen.getByLabelText('Height in centimetres'), '167,5');
  fireEvent.changeText(screen.getByLabelText('Custom Protein g'), ' ');
  fireEvent.changeText(screen.getByLabelText('Custom Fiber g'), '30');
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Save' })); });
  expect(save).toHaveBeenCalledWith({ path: '/nutrition/profile', method: 'PUT', body: {
    sex: 'female', birthYear: 2000, heightCm: 167.5, activity: 'active', goal: 'gain', overrides: { fiber: 30 }, diningHall: 'off' } });
  expect(mockReplace).toHaveBeenCalledWith('/nutrition');
});

it('starts a new student from sensible defaults and asks for a weigh-in', async () => {
  show(day({ profile: null, latestWeightKg: null, diningAvailable: false }));
  render(<NutritionGoalsScreen/>);
  expect(screen.getByText('Add a weigh-in in Gym → Progress; goals use your latest weight.')).toBeOnTheScreen();
  expect(screen.queryByText(/it is on for you now/)).toBeNull();
  expect(screen.getByLabelText('Year of birth')).toHaveDisplayValue('2006');
  expect(screen.getByLabelText('Custom Calories').props.placeholder).toBe('–');
  fireEvent.press(screen.getByRole('radio', { name: 'Male' }));
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Save' })); });
  expect(save).toHaveBeenCalledWith({ path: '/nutrition/profile', method: 'PUT', body: {
    sex: 'male', birthYear: 2006, heightCm: 170, activity: 'moderate', goal: 'maintain', overrides: null, diningHall: 'auto' } });
});

it('blocks an impossible year or height, and shows a failed save', async () => {
  show(day());
  render(<NutritionGoalsScreen/>);
  fireEvent.changeText(screen.getByLabelText('Year of birth'), '1890');
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Save' })); });
  expect(screen.getByRole('alert')).toHaveTextContent('Check your year of birth, height and any custom numbers.');
  expect(save).not.toHaveBeenCalled();
  fireEvent.changeText(screen.getByLabelText('Year of birth'), '2001');
  save.mockRejectedValueOnce(new Error('Server is busy.')).mockRejectedValueOnce('x');
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Save' })); });
  expect(screen.getByRole('alert')).toHaveTextContent('Server is busy.');
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Save' })); });
  expect(screen.getByRole('alert')).toHaveTextContent('Could not save your goals.');
  expect(mockReplace).not.toHaveBeenCalled();
});

it('shows the saving state and leads back to the food diary', () => {
  jest.mocked(useAction).mockReturnValue({ mutateAsync: save, isPending: true } as unknown as ReturnType<typeof useAction>);
  show(day());
  render(<NutritionGoalsScreen/>);
  expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  fireEvent.press(screen.getByRole('button', { name: 'Back to food' }));
  expect(mockReplace).toHaveBeenCalledWith('/nutrition');
});
