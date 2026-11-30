import type { Goal, PersonalTask } from '@campusflow/contracts';
import { localDateAt } from '@campusflow/domain';
import { localPreviewRequest, resetLocalPreview } from '../src/services/local-preview';
import type { Session } from '../src/lib/types';

// The local preview answers the app's API calls from memory so the app can be tried
// without a server. Every supported write must change what the next read returns, and
// anything it cannot do must fail loudly instead of pretending to save.
const session: Session = {
  accessToken: 'local-preview', expiresAt: '2099-01-01T00:00:00.000Z',
  user: { id: '00000000-0000-4000-8000-000000000001', email: 'preview@campusflow.local', displayName: 'Alex', timeZone: 'America/Edmonton', createdAt: '2026-01-01T00:00:00.000Z' },
};
const send = (path: string, method = 'GET', body?: unknown, as = session) =>
  localPreviewRequest(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }, as);
const today = () => localDateAt(new Date().toISOString(), session.user.timeZone);
const stepId = '20000000-0000-4000-8000-000000000001';
beforeEach(resetLocalPreview);

it('serves the simple read routes, a single task and empty lists', async () => {
  expect(await send('/me')).toBe(session.user);
  const tasks = await send('/tasks') as PersonalTask[];
  expect(await send(`/tasks/${tasks[0].id}`)).toEqual(tasks[0]);
  for (const route of ['/academic-items', '/wellness', '/reminders', '/study-plans', '/task-templates']) expect(Array.isArray(await send(route))).toBe(true);
  expect(await send('/academic-items/abc/reminder')).toEqual({ academicItemId: 'abc', leadMinutes: null });
  const goals = await send('/goals') as Goal[];
  expect(await send(`/goals/${goals[0].id}/history`)).toEqual(expect.any(Array));
});

it('defaults journal and focus windows to today', async () => {
  expect(await send('/wellness/journal')).toMatchObject({ from: today(), through: today(), entries: [] });
  expect(await send('/focus-sessions')).toMatchObject({ from: today(), through: today(), sessions: [] });
});

it('refuses a cancelled request and a date outside the sample range', async () => {
  const controller = new AbortController(); controller.abort();
  await expect(localPreviewRequest('/me', { signal: controller.signal }, session)).rejects.toThrow('Preview request cancelled.');
  await expect(send('/today?date=2000-01-01')).rejects.toThrow('Choose a date within the local preview range.');
});

it('starts a fresh sample for another account or time zone', async () => {
  await send('/tasks', 'POST', { title: 'Only mine' });
  const other = { ...session, user: { ...session.user, timeZone: 'Europe/Berlin' } };
  expect((await send('/tasks', 'GET', undefined, other) as PersonalTask[]).some(task => task.title === 'Only mine')).toBe(false);
});

it('edits, snoozes, marks the main goal and deletes a task', async () => {
  const [first, second] = await send('/tasks') as PersonalTask[];
  expect(await send(`/tasks/${first.id}`, 'PATCH', { title: 'Renamed' })).toMatchObject({ title: 'Renamed' });
  expect(await send(`/tasks/${first.id}/snooze`, 'POST', { until: '2099-01-01T00:00:00.000Z' })).toMatchObject({ snoozedUntil: '2099-01-01T00:00:00.000Z' });
  await send(`/tasks/${first.id}/main-goal`, 'POST', { date: today() });
  await send(`/tasks/${second.id}/main-goal`, 'POST', { date: today() });
  const tasks = await send('/tasks') as PersonalTask[];
  expect(tasks.filter(task => task.mainGoalDate === today()).map(task => task.id)).toEqual([second.id]);
  expect(await send(`/tasks/${first.id}`, 'DELETE')).toEqual({ deleted: true });
  await expect(send(`/tasks/${first.id}`, 'PATCH', { title: 'Gone' })).rejects.toThrow('This preview task is no longer available.');
});

const bareTask = async () => (await send('/tasks') as PersonalTask[]).find(task => !task.checklist?.length)!;

it('adds, ticks, renames and removes checklist steps without duplicates', async () => {
  const task = await bareTask();
  await send(`/tasks/${task.id}/checklist`, 'POST', { id: stepId, title: 'Outline' });
  const twice = await send(`/tasks/${task.id}/checklist`, 'POST', { id: stepId, title: 'Outline' }) as PersonalTask;
  expect(twice.checklist).toEqual([{ id: stepId, title: 'Outline', done: false }]);
  expect((await send(`/tasks/${task.id}/checklist/${stepId}`, 'PATCH', { done: true, title: 'Draft' }) as PersonalTask).checklist).toEqual([{ id: stepId, title: 'Draft', done: true }]);
  expect((await send(`/tasks/${task.id}/checklist/${stepId}`, 'DELETE') as PersonalTask).checklist).toEqual([]);
  await expect(send(`/tasks/${task.id}/checklist/${stepId}`, 'PATCH', { done: true })).rejects.toThrow('This preview step is no longer available.');
  await expect(send('/tasks/missing/checklist', 'POST', { id: stepId, title: 'x' })).rejects.toThrow('This preview task is no longer available.');
});

it('limits a task to thirty steps', async () => {
  const task = await bareTask();
  for (let index = 0; index < 30; index++)
    await send(`/tasks/${task.id}/checklist`, 'POST', { id: `20000000-0000-4000-8000-${String(index).padStart(12, '0')}`, title: `Step ${index}` });
  await expect(send(`/tasks/${task.id}/checklist`, 'POST', { id: stepId, title: 'One more' })).rejects.toThrow('This task already has 30 steps.');
});

it('creates, edits, completes, skips, snoozes, pauses and deletes a routine', async () => {
  const [existing] = await send('/goals') as Goal[];
  const goal = await send('/goals', 'POST', { title: 'Stretch', schedule: existing.schedule, timeZone: session.user.timeZone }) as Goal;
  expect(goal).toMatchObject({ title: 'Stretch', category: 'health', pausedAt: null });
  expect(await send(`/goals/${goal.id}`, 'PATCH', { title: 'Stretch daily' })).toMatchObject({ title: 'Stretch daily' });
  expect(await send(`/goals/${goal.id}/complete`, 'POST', { occurrenceKey: today(), state: 'completed' })).toMatchObject({ state: 'completed', completedAt: expect.any(String) });
  expect(await send(`/goals/${goal.id}/complete`, 'POST', { occurrenceKey: today(), state: 'skipped' })).toMatchObject({ state: 'skipped', completedAt: null });
  expect(await send(`/goals/${goal.id}/history`)).toEqual([expect.objectContaining({ state: 'skipped' })]);
  expect(await send(`/goals/${goal.id}/snooze`, 'POST', { until: '2099-01-01T00:00:00.000Z' })).toMatchObject({ snoozedUntil: '2099-01-01T00:00:00.000Z' });
  expect(await send(`/goals/${goal.id}/pause`, 'POST', { paused: true })).toMatchObject({ pausedAt: expect.any(String) });
  expect(await send(`/goals/${goal.id}/pause`, 'POST', { paused: false })).toMatchObject({ pausedAt: null });
  expect(await send(`/goals/${goal.id}`, 'DELETE')).toEqual({ deleted: true });
  await expect(send(`/goals/${goal.id}/pause`, 'POST', { paused: true })).rejects.toThrow('This preview routine is no longer available.');
});

it('saves an event, keeps its settings on a partial update and unsaves it', async () => {
  const [event] = await send('/events') as { id: string; saved: boolean }[];
  const reminder = { kind: 'date', date: today() };
  await send(`/events/${event.id}/saved`, 'PUT', { includedInPlan: true, reminder });
  expect(await send(`/events/${event.id}/saved`, 'PATCH', {})).toMatchObject({ includedInPlan: true, reminder });
  expect((await send('/events') as { id: string; saved: boolean; includedInPlan: boolean }[]).find(row => row.id === event.id))
    .toMatchObject({ saved: true, includedInPlan: true });
  expect(await send(`/events/${event.id}/saved`, 'DELETE')).toEqual({ deleted: true });
  expect((await send('/events') as { id: string; saved: boolean }[]).find(row => row.id === event.id)?.saved).toBe(false);
  await expect(send('/events/missing/saved', 'PUT', {})).rejects.toThrow('This preview event is no longer available.');
});

it('needs the connected API for anything else', async () => {
  await expect(send('/tasks/missing')).rejects.toThrow('This preview task is no longer available.');
  await expect(send('/unknown')).rejects.toThrow('needs the connected API');
  await expect(send('/events/x/saved', 'POST', {})).rejects.toThrow('needs the connected API');
});
