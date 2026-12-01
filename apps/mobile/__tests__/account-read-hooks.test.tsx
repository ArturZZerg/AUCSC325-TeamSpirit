import type { PropsWithChildren } from 'react';
import { renderHook, waitFor } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { useDiningMenu, useExerciseDetails, useFocusHistory, useFoodSearch, useGym, useNutritionDay, useNutritionWeek, usePlanningSnapshot } from '../src/features/queries';
import { api } from '../src/lib/api';
import { queryClient } from '../src/lib/query-client';
import { readCache, writeCache } from '../src/services/cache';
import { useSessionStore } from '../src/store/session';
import type { Session } from '../src/lib/types';
import { accountId, snapshotFixture } from './snapshot-fixture';

// Account-scoped reads must only accept data for the signed-in account and calendar;
// anything else is an error rather than another student's data on screen.
jest.mock('../src/lib/api', () => ({ ...jest.requireActual('../src/lib/api'), api: jest.fn() }));
jest.mock('../src/services/cache', () => ({ readCache: jest.fn(), writeCache: jest.fn(), clearAccountCache: jest.fn() }));
jest.mock('../src/services/reminders', () => ({ clearScheduledReminders: jest.fn() }));
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));

const timeZone = 'America/Edmonton';
const session: Session = { accessToken: 'reads-token', expiresAt: '2099-01-01T00:00:00Z', user: {
  id: accountId, email: 'reads@example.test', displayName: 'Reads', timeZone, createdAt: '2025-01-01T00:00:00Z' } };
const otherAccount = '10000000-0000-4000-8000-000000000099';
const zeros = { kcal: 0, protein: 0, fat: 0, carbs: 0, fiber: 0 };
const gym = (change: object = {}) => ({ accountId, timeZone, capturedAt: '2026-10-23T18:00:00.000Z', enrollment: null, workouts: [], exercises: [], programs: [], bodyWeights: [], ...change });
const day = (change: object = {}) => ({ accountId, timeZone, date: '2026-10-23', capturedAt: '2026-10-23T18:00:00.000Z', profile: null, latestWeightKg: null,
  diningAvailable: false, entries: [], recent: [], ...change });
const week = (change: object = {}) => ({ accountId, timeZone, start: '2026-10-19', through: '2026-10-25', averageDays: 5, totals: zeros, average: zeros,
  days: Array.from({ length: 7 }, (_, index) => ({ date: `2026-10-${19 + index}`, entries: 0, nutrients: zeros })), ...change });
const focusRow = (endedAt: string) => ({ id: '40000000-0000-4000-8000-000000000001', taskId: null, title: 'Read', startedAt: '2026-10-23T16:00:00.000Z', endedAt,
  plannedMinutes: 25, focusedSeconds: 1500, outcome: 'completed', createdAt: endedAt });
const focus = (change: object = {}) => ({ accountId, timeZone, from: '2026-10-23', through: '2026-10-23', capturedAt: '2026-10-23T18:00:00.000Z', sessions: [], ...change });

function Wrapper({ children }: PropsWithChildren) { return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>; }
const answer = (byPath: Record<string, unknown>) => jest.mocked(api).mockImplementation(async (path: string) => {
  if (path in byPath) return byPath[path];
  throw new Error(`unexpected ${path}`);
});
beforeEach(() => {
  jest.clearAllMocks(); queryClient.clear(); queryClient.setDefaultOptions({ queries: { retry: false, staleTime: Infinity, gcTime: Infinity } });
  useSessionStore.setState({ session, ready: true });
  jest.mocked(api).mockReset().mockRejectedValue(new Error('Offline'));
  jest.mocked(readCache).mockReset().mockResolvedValue(undefined); jest.mocked(writeCache).mockResolvedValue(undefined);
});
afterEach(() => queryClient.clear());

describe('gym and nutrition reads', () => {
  it('accepts the account’s gym overview and caches it', async () => {
    answer({ '/gym': gym() });
    const { result } = renderHook(() => useGym(), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.data).toEqual(gym()));
    expect(writeCache).toHaveBeenCalledWith(accountId, `gym:${timeZone}`, gym());
  });

  it.each([
    ['another account', gym({ accountId: otherAccount })],
    ['another time zone', gym({ timeZone: 'UTC' })],
    ['a duplicated workout', gym({ workouts: [1, 2].map(() => ({ id: '50000000-0000-4000-8000-000000000001', programId: 'p', dayId: 'a', title: 'A', unit: 'kg', note: null,
      startedAt: '2026-10-22T17:00:00.000Z', endedAt: '2026-10-22T18:00:00.000Z', createdAt: '2026-10-22T18:00:00.000Z', exercises: [] })) })],
  ])('rejects a gym overview for %s', async (_label, data) => {
    answer({ '/gym': data });
    const { result } = renderHook(() => useGym(), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.error?.message).toContain('Gym history does not belong to this account.'));
    expect(result.current.data).toBeUndefined();
  });

  it('reads the diary day and week only for this account and date', async () => {
    answer({ '/nutrition/day/2026-10-23': day(), '/nutrition/week/2026-10-23': week(), '/nutrition/day/2026-10-24': day(), '/nutrition/week/2026-10-26': week() });
    const daily = renderHook(() => useNutritionDay('2026-10-23'), { wrapper: Wrapper });
    const weekly = renderHook(() => useNutritionWeek('2026-10-23'), { wrapper: Wrapper });
    await waitFor(() => expect(daily.result.current.data?.date).toBe('2026-10-23'));
    await waitFor(() => expect(weekly.result.current.data?.start).toBe('2026-10-19'));
    const wrongDay = renderHook(() => useNutritionDay('2026-10-24'), { wrapper: Wrapper });
    const wrongWeek = renderHook(() => useNutritionWeek('2026-10-26'), { wrapper: Wrapper });
    await waitFor(() => expect(wrongDay.result.current.error?.message).toContain('Diary does not belong to this account.'));
    await waitFor(() => expect(wrongWeek.result.current.error?.message).toContain('Week does not belong to this account.'));
  });

  it('searches foods only from two characters, after the user pauses typing', async () => {
    answer({ '/nutrition/foods?q=ri': { query: 'ri', foods: [] } });
    const { result, rerender } = renderHook(({ text }: { text: string }) => useFoodSearch(text), { wrapper: Wrapper, initialProps: { text: 'r' } });
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(api).not.toHaveBeenCalled();
    rerender({ text: ' ri ' });
    await waitFor(() => expect(result.current.data).toEqual({ query: 'ri', foods: [] }));
    expect(api).toHaveBeenCalledWith('/nutrition/foods?q=ri', expect.anything());
  });

  it('loads the dining menu only when it is enabled', async () => {
    const menu = { date: '2026-10-23', published: false, fetchedAt: null, error: null, meals: [] };
    answer({ '/nutrition/dining/2026-10-23': menu });
    const off = renderHook(() => useDiningMenu('2026-10-23', false), { wrapper: Wrapper });
    expect(off.result.current.fetchStatus).toBe('idle');
    const on = renderHook(() => useDiningMenu('2026-10-23', true), { wrapper: Wrapper });
    await waitFor(() => expect(on.result.current.data).toEqual(menu));
  });

  it('reads exercise instructions by encoded id, and not while signed out', async () => {
    answer({ '/gym/exercises/Barbell%2FSquat/details': { id: 'Barbell_Squat', instructions: ['Brace.'], photos: [] } });
    const { result } = renderHook(() => useExerciseDetails('Barbell/Squat'), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.data?.instructions).toEqual(['Brace.']));
    useSessionStore.setState({ session: null });
    const signedOut = renderHook(() => useExerciseDetails('Other'), { wrapper: Wrapper });
    expect(signedOut.result.current.fetchStatus).toBe('idle');
  });
});

describe('focus history and planning snapshot', () => {
  const path = '/focus-sessions?from=2026-10-23&through=2026-10-23';
  it('accepts sessions that ended inside the local days asked for', async () => {
    answer({ [path]: focus({ sessions: [focusRow('2026-10-23T16:25:00.000Z')] }) });
    const { result } = renderHook(() => useFocusHistory('2026-10-23', '2026-10-23'), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.data?.sessions).toHaveLength(1));
  });

  it.each([
    ['a session outside the range', focus({ sessions: [focusRow('2026-10-24T07:30:00.000Z')] })],
    ['a repeated session', focus({ sessions: [focusRow('2026-10-23T16:25:00.000Z'), focusRow('2026-10-23T16:25:00.000Z')] })],
    ['another account', focus({ accountId: otherAccount })],
    ['another range', focus({ through: '2026-10-24' })],
  ])('rejects focus history with %s', async (_label, data) => {
    answer({ [path]: data });
    const { result } = renderHook(() => useFocusHistory('2026-10-23', '2026-10-23'), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.error?.message).toContain('Focus history does not cover this account calendar.'));
  });

  it('uses the newer of the cached and server snapshot, and rejects another calendar', async () => {
    const server = { ...snapshotFixture(), timeZone };
    const cached = { ...server, capturedAt: '2099-01-01T00:00:00Z' };
    jest.mocked(readCache).mockResolvedValue(cached);
    answer({ '/snapshot?date=2025-03-08': server });
    const { result } = renderHook(() => usePlanningSnapshot('2025-03-08'), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.data?.capturedAt).toBe('2099-01-01T00:00:00Z'));
    expect(result.current).toMatchObject({ timeZone, accountId });

    queryClient.clear(); jest.mocked(readCache).mockResolvedValue(undefined);
    answer({ '/snapshot?date=2025-03-09': { ...server, timeZone: 'UTC' } });
    const other = renderHook(() => usePlanningSnapshot('2025-03-09'), { wrapper: Wrapper });
    await waitFor(() => expect(other.result.current.error?.message).toContain('Snapshot does not belong to this account calendar'));
  });
});
