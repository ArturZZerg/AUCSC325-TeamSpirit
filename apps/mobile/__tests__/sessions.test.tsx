import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import SessionsScreen from '../app/sessions';
import { api } from '../src/lib/api';
import { useSessionStore } from '../src/store/session';

jest.mock('expo-router', () => ({ useRouter: () => ({ replace: jest.fn() }) }));
jest.mock('../src/lib/api', () => ({ ...jest.requireActual('../src/lib/api'), api: jest.fn() }));
jest.mock('../src/store/session', () => {
  const mockSignOut = jest.fn();
  const state = { session: { accessToken: 'current-token', user: { id: '10000000-0000-4000-8000-000000000001', email: 'student@example.test', displayName: 'Student', timeZone: 'UTC', createdAt: '2026-01-01T00:00:00.000Z' } }, signOut: mockSignOut };
  const useSessionStore = Object.assign((select: (value: typeof state) => unknown) => select(state), { getState: () => state });
  return { useSessionStore };
});
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: jest.requireActual('react-native').View }));
jest.mock('@expo/vector-icons/Ionicons', () => 'Icon');

const mockSignOut = (useSessionStore as unknown as { getState(): { signOut: jest.Mock } }).getState().signOut;

const active = [
  { id: '20000000-0000-4000-8000-000000000001', createdAt: '2026-11-29T10:00:00.000Z', expiresAt: '2026-12-29T10:00:00.000Z', current: true },
  { id: '20000000-0000-4000-8000-000000000002', createdAt: '2026-11-28T10:00:00.000Z', expiresAt: '2026-12-28T10:00:00.000Z', current: false },
];

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(api).mockImplementation(async path => path === '/auth/sessions' ? { sessions: active } : { revoked: true });
  mockSignOut.mockResolvedValue(undefined);
});

it('shows active sessions and revokes an individual non-current session', async () => {
  render(<SessionsScreen/>);
  expect(await screen.findByText('This device')).toBeOnTheScreen();
  expect(screen.getByText('Signed-in session')).toBeOnTheScreen();
  fireEvent.press(screen.getByRole('button', { name: 'Revoke' }));
  expect(await screen.findByText('This device')).toBeOnTheScreen();
  expect(api).toHaveBeenCalledWith('/auth/sessions/20000000-0000-4000-8000-000000000002', expect.objectContaining({ method: 'DELETE' }));
  expect(mockSignOut).not.toHaveBeenCalled();
});

it('requires confirmation and signs out locally after revoking every session', async () => {
  render(<SessionsScreen/>);
  fireEvent.press(await screen.findByRole('button', { name: 'Sign out everywhere' }));
  expect(screen.getByText('Sign out of every session?')).toBeOnTheScreen();
  fireEvent.press(screen.getByRole('button', { name: 'Confirm sign out everywhere' }));
  await screen.findByText('This device');
  expect(api).toHaveBeenCalledWith('/auth/sessions/revoke-all', expect.objectContaining({ method: 'POST' }));
  await waitFor(() => expect(mockSignOut).toHaveBeenCalledTimes(1));
});
