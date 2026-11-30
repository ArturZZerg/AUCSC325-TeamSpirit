import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { RefreshControl } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import TodayScreen from '../app/(tabs)/today';
import { useAction, useToday } from '../src/features/queries';
import type { PlanItem, Today } from '../src/lib/types';

jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('expo-router', () => ({ useLocalSearchParams: jest.fn(), router: { push: jest.fn() } }));
jest.mock('../src/features/day-agenda', () => ({ DayAgenda: () => null }));
jest.mock('../src/features/up-next-card', () => ({ UpNextCard: () => null }));
jest.mock('../src/features/queries', () => ({ useTasks: () => ({ data: undefined }), useAcademic: () => ({ data: undefined }), useCourses: () => ({ data: undefined }), useAction: jest.fn(), useToday: jest.fn() }));

const date = '2026-10-03';
const task: PlanItem = {
  key: 'personalTask:10000000-0000-4000-8000-000000000001', kind: 'personalTask',
  entityId: '10000000-0000-4000-8000-000000000001', occurrenceKey: null, title: 'Buy groceries',
  schedule: null, due: { kind: 'date', date }, state: 'today', isMainGoal: false,
  priority: 'medium', allowedActions: ['complete', 'snooze', 'open'],
};
const recurring: PlanItem = { ...task, key: `${task.key}:${date}`, occurrenceKey: date, title: 'Daily reading' };
const goal: PlanItem = {
  ...task, key: 'goal:20000000-0000-4000-8000-000000000001:2026-10-02', kind: 'goal',
  entityId: '20000000-0000-4000-8000-000000000001', title: 'Go for a walk',
  occurrenceKey: '2026-10-02', allowedActions: ['complete', 'skip', 'snooze', 'open'],
};
const mutate = jest.fn();
const refetch = jest.fn();
function plan(items: PlanItem[]): Today {
  return { date, timeZone: 'America/Edmonton', generatedAt: '2026-10-03T12:00:00Z',
    sourceStatus: { availability: 'notConnected', lastSuccessfulSyncAt: null, coveredFrom: null, coveredThrough: null },
    items, upcoming: [], campusEvents: [] };
}
function show(items: PlanItem[], overrides = {}) {
  jest.mocked(useToday).mockReturnValue({ date, timeZone: 'America/Edmonton', data: plan(items), isLoading: false, isRefetching: false, refetch, ...overrides } as unknown as ReturnType<typeof useToday>);
}

beforeEach(() => {
  jest.clearAllMocks();
  mutate.mockReset().mockResolvedValue(undefined);
  refetch.mockReset().mockResolvedValue(undefined);
  jest.mocked(useLocalSearchParams).mockReturnValue({ date });
  jest.mocked(useAction).mockReturnValue({ mutateAsync: mutate, isPending: false } as unknown as ReturnType<typeof useAction>);
  show([task]);
  jest.spyOn(Date, 'now').mockReturnValue(new Date('2026-10-03T18:00:00Z').getTime());
});
afterEach(() => { jest.restoreAllMocks(); });
function expandDone(count: number) { fireEvent.press(screen.getByRole('button', { name: `Show ${count} done` })); }
it('opens the day-end review for the displayed calendar day without a mutation', () => {
  render(<TodayScreen/>); fireEvent.press(screen.getByRole('button', { name: 'Review this day' }));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/day-review', params: { date } }); expect(mutate).not.toHaveBeenCalled();
});

describe('Today occurrence controls (ToR 3.4, 4, 5, 7)', () => {
  it('filters the plan by kind without changing saved work and restores all items', () => {
    const coursework = { ...task, key: 'academic:filter', kind: 'academic' as const, title: 'Write the lab report', allowedActions: ['open' as const] };
    show([task, coursework]);
    render(<TodayScreen/>);
    fireEvent.press(screen.getByRole('tab', { name: 'Filter coursework' }));
    expect(screen.getByText('Write the lab report')).toBeOnTheScreen();
    expect(screen.queryByText('Buy groceries')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Filter coursework', selected: true })).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('tab', { name: 'Filter all' }));
    expect(screen.getByText('Buy groceries')).toBeOnTheScreen();
    expect(mutate).not.toHaveBeenCalled();
  });
  it('keeps task capture available when the selected category has no work', () => {
    render(<TodayScreen/>);
    fireEvent.press(screen.getByRole('tab', { name: 'Filter events' }));
    expect(screen.getByText('Nothing to do in this category. A little breathing room.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Add a task to this day' })).toBeEnabled();
    expect(mutate).not.toHaveBeenCalled();
  });
  it('keeps Today to four shortcuts; workload, review and study plans live in Week and Coursework', () => {
    render(<TodayScreen/>);
    for (const name of ['Focus space', 'Plan your week', 'Month calendar', 'Coursework']) expect(screen.getByRole('button', { name })).toBeOnTheScreen();
    for (const name of ['Organise my workload', 'Review your week', 'My study plans']) expect(screen.queryByRole('button', { name })).toBeNull();
  });
  it('points an empty plan at the next deadline instead of saying nothing is planned', () => {
    jest.mocked(useToday).mockReturnValue({ date, timeZone: 'America/Edmonton', isLoading: false, isRefetching: false, refetch,
      data: { ...plan([]), upcoming: [{ ...task, key: 'academic:1', kind: 'academic', title: 'Assignment 5', state: 'upcoming', due: { kind: 'date', date: '2026-10-05' } }] } } as unknown as ReturnType<typeof useToday>);
    render(<TodayScreen/>);
    expect(screen.getByText(/^Next due: Assignment 5 · /)).toBeOnTheScreen(); expect(screen.queryByText('Nothing planned yet')).toBeNull();
  });
  it('offers guided setup on an empty day and keeps the guide accessible with existing plans', () => {
    show([]); const ui = render(<TodayScreen/>);
    fireEvent.press(screen.getByText('Build my daily plan')); expect(router.push).toHaveBeenCalledWith('/get-started');
    show([task]); ui.rerender(<TodayScreen/>); expect(screen.queryByText('Build my daily plan')).toBeNull();
    fireEvent.press(screen.getByText('Get started')); expect(router.push).toHaveBeenLastCalledWith('/get-started');
  });
  it('opens the weekly planner from Today', () => {
    render(<TodayScreen/>);
    fireEvent.press(screen.getByRole('button', { name: 'Plan your week' }));
    expect(router.push).toHaveBeenCalledWith('/planner');
  });
  it('opens the academic workspace from Today', () => {
    render(<TodayScreen/>);
    fireEvent.press(screen.getByRole('button', { name: 'Coursework' }));
    expect(router.push).toHaveBeenCalledWith('/academics');
  });
  it('opens free focus or preselects an open one-time task', () => {
    render(<TodayScreen/>); fireEvent.press(screen.getByRole('button', { name: 'Focus space' })); expect(router.push).toHaveBeenCalledWith('/focus');
    fireEvent.press(screen.getByText('Focus on this')); expect(router.push).toHaveBeenCalledWith({ pathname: '/focus', params: { taskId: task.entityId } });
  });
  it('uses the query account date for the header when no date is selected', () => {
    jest.mocked(useLocalSearchParams).mockReturnValue({});
    show([], { date: '2026-10-02' });
    render(<TodayScreen/>);
    expect(useToday).toHaveBeenCalledWith(undefined);
    expect(screen.getByText('Friday, October 2')).toBeOnTheScreen();
  });

  it('shows timed campus events in the account timezone', () => {
    const data = { ...plan([]), campusEvents: [{ id: '30000000-0000-4000-8000-000000000001',
      title: 'Campus meetup', description: null, category: null, source: 'fixture', externalId: 'meetup',
      timing: { kind: 'timed' as const, startsAt: '2026-10-03T18:00:00Z', endsAt: null }, location: null, url: null }] };
    show([], { timeZone: 'Pacific/Honolulu', data });
    render(<TodayScreen/>);
    expect(useToday).toHaveBeenCalledWith(date);
    expect(screen.getByText(/^0?8:00\s(AM|am|a\.m\.)$/)).toBeOnTheScreen(); expect(screen.queryByText(/· Campus$/)).toBeNull();
  });

  it('completes a one-time task without sending an occurrence date', async () => {
    render(<TodayScreen/>);
    fireEvent.press(screen.getByRole('button', { name: 'Complete' }));
    await waitFor(() => expect(mutate).toHaveBeenCalledWith({ path: `/tasks/${task.entityId}/complete`, body: { completed: true } }));
  });

  it.each([false, true])('uses the recurring occurrence identity for completion/undo (completed=%s)', async completed => {
    const occurrence = { ...recurring, state: completed ? 'completed' as const : 'today' as const,
      allowedActions: completed ? ['uncomplete' as const, 'open' as const] : recurring.allowedActions };
    show([occurrence]);
    render(<TodayScreen/>); if (completed) expandDone(1);
    fireEvent.press(screen.getByRole('button', { name: completed ? 'Undo completion' : 'Complete' }));
    await waitFor(() => expect(mutate).toHaveBeenCalledWith({ path: `/tasks/${task.entityId}/complete`,
      body: { completed: !completed, occurrenceKey: recurring.occurrenceKey } }));
  });

  it('undoes one-time completion without an occurrence date', async () => {
    show([{ ...task, state: 'completed', allowedActions: ['uncomplete', 'open'] }]);
    render(<TodayScreen/>); expandDone(1);
    fireEvent.press(screen.getByRole('button', { name: 'Undo completion' }));
    await waitFor(() => expect(mutate).toHaveBeenCalledWith({ path: `/tasks/${task.entityId}/complete`, body: { completed: false } }));
  });

  it.each([['Complete', 'completed'], ['Skip today', 'skipped']])('sends the goal occurrence in its own zone for %s', async (label, state) => {
    show([goal]);
    render(<TodayScreen/>);
    fireEvent.press(screen.getByRole('button', { name: label }));
    await waitFor(() => expect(mutate).toHaveBeenCalledWith({ path: `/goals/${goal.entityId}/complete`,
      body: { occurrenceKey: '2026-10-02', state } }));
  });

  it('requires a supplied goal occurrence instead of substituting the displayed date', async () => {
    show([{ ...goal, occurrenceKey: null }]);
    render(<TodayScreen/>);
    fireEvent.press(screen.getByRole('button', { name: 'Complete' }));
    await screen.findByRole('alert');
    expect(screen.getByText('Refresh your plan before changing this goal.')).toBeOnTheScreen();
    expect(mutate).not.toHaveBeenCalled();
  });

  it('honors allowed actions and keeps academic/events and terminal goals read-only', () => {
    show([
      { ...task, allowedActions: ['open'] },
      { ...goal, state: 'completed', allowedActions: ['open'] },
      { ...goal, key: 'skipped-goal', state: 'skipped', allowedActions: ['open'] },
      { ...task, key: 'academic', kind: 'academic', state: 'submitted', title: 'Submitted essay', allowedActions: ['open'] },
      { ...task, key: 'event', kind: 'event', title: 'Campus event', allowedActions: ['open'] },
    ]);
    render(<TodayScreen/>); expandDone(3);
    for (const name of ['Complete', 'Undo completion', 'Skip today', 'Snooze 1 hour']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.getByText('Submitted essay')).toBeOnTheScreen();
    expect(screen.getByText('Campus event')).toBeOnTheScreen();
    expect(mutate).not.toHaveBeenCalled();
  });

  it('shows an offline write failure, preserves the item state, and permits retry', async () => {
    mutate.mockRejectedValueOnce(new Error('Network unavailable'));
    render(<TodayScreen/>);
    fireEvent.press(screen.getByRole('button', { name: 'Complete' }));
    await screen.findByText('Network unavailable');
    expect(screen.getByRole('alert')).toHaveTextContent('Network unavailable');
    expect(screen.getByText('Due today')).toBeOnTheScreen();
    expect(screen.getByText('Buy groceries')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Complete' })).toBeEnabled();
    fireEvent.press(screen.getByRole('button', { name: 'Complete' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(mutate).toHaveBeenCalledTimes(2);
  });

  it('shows a helpful fallback for non-Error rejections', async () => {
    mutate.mockRejectedValueOnce('offline');
    render(<TodayScreen/>);
    fireEvent.press(screen.getByRole('button', { name: 'Complete' }));
    await screen.findByText('Could not save the change. Please try again.');
  });

  it('blocks repeated taps and other item actions until the request finishes', async () => {
    let resolve!: () => void;
    mutate.mockReturnValueOnce(new Promise<void>(done => { resolve = done; }));
    show([task, goal]);
    render(<TodayScreen/>);
    const complete = screen.getAllByRole('button', { name: 'Complete' })[0];
    const skip = screen.getByRole('button', { name: 'Skip today' });
    act(() => {
      fireEvent.press(complete);
      fireEvent.press(complete);
      fireEvent.press(skip);
    });
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Complete' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Skip today' })).toBeDisabled();
    expect(screen.getAllByText('Due today')).toHaveLength(2);
    await act(async () => { resolve(); });
    expect(screen.getByRole('button', { name: 'Skip today' })).toBeEnabled();
  });

  it('renders the refreshed server state after a successful action', async () => {
    let resolve!: () => void;
    mutate.mockReturnValueOnce(new Promise<void>(done => { resolve = done; }));
    const view = render(<TodayScreen/>);
    fireEvent.press(screen.getByRole('button', { name: 'Complete' }));
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await act(async () => { resolve(); });
    expect(screen.queryByRole('button', { name: 'Saving…' })).toBeNull();
    // The screen itself never claims success before the API's refreshed plan.
    expect(screen.getByText('Due today')).toBeOnTheScreen();
    show([{ ...task, state: 'completed', allowedActions: ['uncomplete', 'open'] }]);
    view.rerender(<TodayScreen/>);
    expect(screen.getByText('All clear for this day.')).toBeOnTheScreen(); expandDone(1);
    expect(screen.getAllByText('Done')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Undo completion' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Complete' })).toBeNull();
  });

  it.each([task, recurring])('snoozes a task without changing its deadline or completion (occurrence=$occurrenceKey)', async item => {
    show([item]); render(<TodayScreen/>);
    fireEvent.press(screen.getByRole('button', { name: 'Snooze 1 hour' }));
    await waitFor(() => expect(mutate).toHaveBeenCalledWith({ path: `/tasks/${item.entityId}/snooze`,
      body: { until: '2026-10-03T19:00:00.000Z' } }));
    expect(screen.getByText('Due today')).toBeOnTheScreen();
    expect(item.due).toEqual(task.due);
  });

  it('snoozes a goal without sending an occurrence identity', async () => {
    show([goal]); render(<TodayScreen/>);
    fireEvent.press(screen.getByRole('button', { name: 'Snooze 1 hour' }));
    await waitFor(() => expect(mutate).toHaveBeenCalledWith({ path: `/goals/${goal.entityId}/snooze`,
      body: { until: '2026-10-03T19:00:00.000Z' } }));
  });

  it('snoozes a goal without requiring an occurrence identity', async () => {
    show([{ ...goal, occurrenceKey: null }]); render(<TodayScreen/>);
    fireEvent.press(screen.getByRole('button', { name: 'Snooze 1 hour' }));
    await waitFor(() => expect(mutate).toHaveBeenCalledWith({ path: `/goals/${goal.entityId}/snooze`,
      body: { until: '2026-10-03T19:00:00.000Z' } }));
  });

  it('rechecks the current day if midnight passes after rendering a selected plan', async () => {
    render(<TodayScreen/>);
    jest.mocked(Date.now).mockReturnValue(new Date('2026-10-04T06:00:00Z').getTime());
    fireEvent.press(screen.getByRole('button', { name: 'Snooze 1 hour' }));
    await screen.findByText('Open today’s plan before snoozing.');
    expect(mutate).not.toHaveBeenCalled();
  });

  it('snoozes for an elapsed hour across the spring daylight-saving jump', async () => {
    jest.mocked(Date.now).mockReturnValue(new Date('2025-03-09T08:30:00Z').getTime());
    show([task], { date: '2025-03-09' }); render(<TodayScreen/>);
    fireEvent.press(screen.getByRole('button', { name: 'Snooze 1 hour' }));
    await waitFor(() => expect(mutate).toHaveBeenCalledWith({ path: `/tasks/${task.entityId}/snooze`,
      body: { until: '2025-03-09T09:30:00.000Z' } }));
  });

  it.each(['2026-10-02', '2026-10-04'])('hides time-relative snooze on selected date %s', selected => {
    show([task, goal], { date: selected }); render(<TodayScreen/>);
    expect(screen.queryByRole('button', { name: 'Snooze 1 hour' })).toBeNull();
  });

  it('does not claim an offline snooze succeeded and lets the user retry', async () => {
    mutate.mockRejectedValueOnce(new Error('Network unavailable'));
    render(<TodayScreen/>); fireEvent.press(screen.getByRole('button', { name: 'Snooze 1 hour' }));
    await screen.findByText('Network unavailable');
    expect(screen.getByText('Due today')).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('button', { name: 'Snooze 1 hour' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(mutate).toHaveBeenCalledTimes(2);
  });

  it('blocks repeated snooze taps and completion until the write finishes', async () => {
    let resolve!: () => void;
    mutate.mockReturnValueOnce(new Promise<void>(done => { resolve = done; }));
    render(<TodayScreen/>);
    const snooze = screen.getByRole('button', { name: 'Snooze 1 hour' });
    act(() => { fireEvent.press(snooze); fireEvent.press(snooze); fireEvent.press(screen.getByRole('button', { name: 'Complete' })); });
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await act(async () => { resolve(); });
    expect(screen.getByRole('button', { name: 'Snooze 1 hour' })).toBeEnabled();
  });

  it('lets the user refresh a cached plan after a read failure', () => {
    show([task], { error: new Error('Offline') });
    render(<TodayScreen/>);
    expect(screen.getByText('Buy groceries')).toBeOnTheScreen();
    expect(screen.getByText('Couldn’t refresh. Showing saved information when available.')).toBeOnTheScreen();
    fireEvent(screen.UNSAFE_getByType(RefreshControl), 'refresh');
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(mutate).not.toHaveBeenCalled();
  });
});

it('warns when Canvas data has aged while retaining saved work (#189)', () => {
  const data = plan([task]);
  data.sourceStatus = { availability: 'stale', lastSuccessfulSyncAt: '2026-09-03T12:00:00Z', coveredFrom: null, coveredThrough: null };
  show([task], { data });
  render(<TodayScreen/>);
  expect(screen.getByText('Buy groceries')).toBeOnTheScreen();
  expect(screen.getByText('Canvas information may be out of date. These are your last saved items.')).toBeOnTheScreen();
  expect(mutate).not.toHaveBeenCalled();
});

it('explains a connection that has not finished its first Canvas sync (#189)', () => {
  const data = plan([task]);
  data.sourceStatus = { availability: 'stale', lastSuccessfulSyncAt: null, coveredFrom: null, coveredThrough: null };
  show([task], { data });
  render(<TodayScreen/>);
  expect(screen.getByText('Canvas hasn’t finished its first sync yet. Your coursework will appear once it does.')).toBeOnTheScreen();
  expect(screen.queryByText('Canvas information may be out of date. These are your last saved items.')).toBeNull();
});
