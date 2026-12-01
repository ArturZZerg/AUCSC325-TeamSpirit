import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { Reminder } from '@campusflow/contracts';
import { addCalendarDays, instantAtLocalTime, localDateAt, reminderAfterQuietHours } from '@campusflow/domain';
import type { NotificationPreferences } from '@/lib/types';
import { readCache } from './cache';
import { reminderSchema } from '@campusflow/contracts';
import { confirmTaskReminderSuppression, filterTaskReminders, loadTaskReminderSuppression, persistTaskReminderSuppression, resetTaskReminderSuppression } from './task-reminder-suppression';
import { useReminderStatus } from '@/store/reminder-status';

const prefix = 'campusflow:';
let revision = 0;
let pending = Promise.resolve();
function serialize(operation: () => Promise<void>) {
  pending = pending.catch(() => undefined).then(operation);
  return pending;
}
/** Morning overview: account-zone wall time, scheduled a week ahead and refreshed on each reconcile. */
export const overviewTime = '08:00';
const overviewDays = 7;
export function overviewSchedule(accountId: string, timeZone: string, preferences: NotificationPreferences, now: number) {
  const schedule = new Map<string, string>();
  if (!preferences.dailyOverviewEnabled) return schedule;
  const today = localDateAt(new Date(now).toISOString(), timeZone);
  for (let offset = 0; offset < overviewDays; offset++) {
    const date = addCalendarDays(today, offset);
    let at: string;
    try { at = instantAtLocalTime(date, overviewTime, timeZone); } catch { continue; }
    const fireAt = new Date(reminderAfterQuietHours(at, timeZone, preferences.quietHoursStart, preferences.quietHoursEnd)).toISOString();
    if (Date.parse(fireAt) > now) schedule.set(`${prefix}${accountId}:overview-${date}`, fireAt);
  }
  return schedule;
}
/**
 * iOS keeps only the 64 soonest pending local notifications and some Android builds fail
 * past ~500 alarms (#249). Schedule the soonest ones with headroom; later reminders are
 * picked up by a later reconcile as these fire.
 */
export const maxScheduledNotifications = 60;
export type ReminderContext = { accountId: string; timeZone: string; preferences: NotificationPreferences; isCurrent(): boolean };
const ownedNotification = (item: Notifications.NotificationRequest) => item.content.data?.campusFlowReminder === true
  || String(item.content.data?.stableId ?? '').startsWith(prefix);

export async function ensureNotificationPermission(): Promise<boolean> {
  const existing = await Notifications.getPermissionsAsync();
  return existing.granted || (await Notifications.requestPermissionsAsync()).granted;
}

export function clearScheduledReminders(): Promise<void> {
  // Invalidate already-queued reconciliation immediately, then wait for any
  // native scheduling call already in progress before clearing its result.
  ++revision;
  resetTaskReminderSuppression();
  if (Platform.OS === 'web') return Promise.resolve();
  return serialize(async () => {
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    for (const item of scheduled.filter(ownedNotification)) await Notifications.cancelScheduledNotificationAsync(item.identifier);
    useReminderStatus.setState({ accountId: undefined, error: undefined, persistenceError: undefined });
  });
}

export function reconcileReminders(reminders: Reminder[], context: ReminderContext): Promise<void> {
  const requestedRevision = revision;
  const current = () => requestedRevision === revision && context.isCurrent();
  return serialize(async () => {
    if (!current()) return;
    await loadTaskReminderSuppression(context.accountId);
    await persistTaskReminderSuppression(context.accountId, current).catch(() => undefined);
    if (!current()) return;
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    if (!current()) return;
    const permission = await Notifications.getPermissionsAsync();
    if (!current()) return;
    const preferences = context.preferences;
    const categoryEnabled = { personalTask: preferences.personalEnabled, academicItem: preferences.academicEnabled,
      goal: preferences.goalEnabled, savedEvent: preferences.eventEnabled };
    const expected = new Map<string, string>(filterTaskReminders(context.accountId, reminders).filter(reminder => permission.granted && reminder.enabled && categoryEnabled[reminder.targetKind]).map(reminder => {
      const fireAt = new Date(reminderAfterQuietHours(reminder.fireAt, context.timeZone, preferences.quietHoursStart, preferences.quietHoursEnd)).toISOString();
      return [`${prefix}${context.accountId}:${reminder.id}`, fireAt] as const;
    }).filter(([, fireAt]) => Date.parse(fireAt) > Date.now()));
    const overviews = permission.granted ? overviewSchedule(context.accountId, context.timeZone, preferences, Date.now()) : new Map<string, string>();
    for (const [key, fireAt] of overviews) expected.set(key, fireAt);
    // Keep the soonest; ties break on the stable key so repeated reconciles keep the same set.
    const soonest = [...expected].sort(([leftKey, left], [rightKey, right]) => Date.parse(left) - Date.parse(right) || leftKey.localeCompare(rightKey));
    for (const [key] of soonest.slice(maxScheduledNotifications)) expected.delete(key);
    const isOverview = (key: string) => overviews.has(key);
    const kept = new Set<string>();
    for (const item of scheduled.filter(ownedNotification)) {
      if (!current()) return;
      const key = String(item.content.data?.stableId ?? '');
      if (expected.has(key) && item.content.data?.fireAt === expected.get(key) && item.content.data?.accountId === context.accountId && !kept.has(key)
        && (isOverview(key) ? item.content.data?.campusFlowOverview === true : item.content.data?.reminderId === key.split(':')[2])) kept.add(key);
      else await Notifications.cancelScheduledNotificationAsync(item.identifier);
    }
    for (const [key, fireAt] of expected) {
      if (!current()) return;
      if (kept.has(key) || Date.parse(fireAt) <= Date.now()) continue;
      const taskTarget = reminders.find(reminder => reminder.id === key.split(':')[2] && reminder.targetKind === 'personalTask');
      await Notifications.scheduleNotificationAsync({ identifier: key,
        content: isOverview(key)
          ? { title: 'Your plan for today', body: 'See what’s due, planned and coming up in CampusFlow.',
            data: { campusFlowOverview: true, accountId: context.accountId, stableId: key, fireAt } }
          : { title: 'CampusFlow reminder', body: 'Something in your plan is coming up.',
            data: { campusFlowReminder: true, accountId: context.accountId, reminderId: key.split(':')[2], stableId: key, fireAt,
              ...(taskTarget ? { targetKind: 'personalTask', targetId: taskTarget.targetId } : {}) } },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(fireAt) },
      });
    }
  }).then(() => {
    if (current()) useReminderStatus.setState({ accountId: context.accountId, error: undefined });
  }).catch(error => {
    if (current()) useReminderStatus.setState(status => ({ accountId: context.accountId, error: 'Couldn’t update device reminders. Retry in Settings.',
      persistenceError: status.accountId === context.accountId ? status.persistenceError : undefined }));
    throw error;
  });
}

/** Cancel confirmed obsolete task intent without requiring preferences or a successful refetch. */
export function suppressConfirmedTaskReminders(taskId: string, accountId: string, isCurrent: () => boolean, known: Reminder[]): Promise<void> {
  if (!isCurrent()) return Promise.resolve();
  ++revision; // Obsolete reconciliation must finish before this cancellation.
  confirmTaskReminderSuppression(accountId, taskId);
  return serialize(async () => {
    await persistTaskReminderSuppression(accountId, isCurrent).catch(() => undefined);
    if (!isCurrent() || Platform.OS === 'web') return;
    let mappingUnavailable = false;
    const cached = reminderSchema.array().safeParse(await readCache(accountId, 'reminders').catch(() => { mappingUnavailable = true; return undefined; }));
    const ids = new Set([...known, ...(cached.success ? cached.data : [])]
      .filter(reminder => reminder.targetKind === 'personalTask' && reminder.targetId === taskId).map(reminder => reminder.id));
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    for (const item of scheduled.filter(ownedNotification)) {
      if (!isCurrent()) return;
      const data = item.content.data;
      const stableId = String(data?.stableId ?? '');
      const ownedByAccount = data?.accountId === accountId || data?.accountId === undefined && stableId.startsWith(`${prefix}${accountId}:`);
      const reminderId = String(data?.reminderId ?? stableId.split(':')[2] ?? '');
      if (ownedByAccount && (ids.has(reminderId)
        || data?.targetKind === 'personalTask' && data.targetId === taskId)) await Notifications.cancelScheduledNotificationAsync(item.identifier);
    }
    if (mappingUnavailable) throw new Error('The saved reminder mapping could not be read.');
    if (isCurrent()) useReminderStatus.setState({ accountId, error: undefined });
  }).catch(error => {
    if (isCurrent()) useReminderStatus.setState({ accountId, error: 'Your task change is saved. Couldn’t cancel its device reminder. Retry reminders in Settings.' });
    throw error;
  });
}
