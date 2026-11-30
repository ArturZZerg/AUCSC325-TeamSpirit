import { Temporal } from '@js-temporal/polyfill';

export * from './classes';
export * from './source-freshness';
export * from './study-windows';
export * from './study-distribution';
export * from './focus-report';
export * from './goal-streaks';
export * from './grades';
export * from './gym';
export * from './gym-stats';
export * from './nutrition';

export type DateOnly = string;
export type TimedOrDate = { kind: 'instant'; at: string } | { kind: 'date'; date: DateOnly };
export type Priority = 'low' | 'medium' | 'high';
export type TaskState = 'upcoming' | 'today' | 'completed' | 'overdue' | 'skipped' | 'snoozed' | 'submitted' | 'graded';
export type Recurrence = { frequency: 'daily'; interval?: number } | { frequency: 'weekly'; weekdays: number[]; interval?: number };
export type GoalSchedule = { kind: 'daily' } | { kind: 'weekly'; weekdays: number[] } | { kind: 'weeklyTarget'; target: number };
export interface PersonalTask { id: string; title: string; priority: Priority; due?: TimedOrDate; scheduled?: TimedOrDate; recurrence?: Recurrence; completedAt?: string; completedOccurrenceKeys?: DateOnly[]; snoozedUntil?: string; mainGoalDate?: DateOnly; }
/** `courseActive: false` means the item's course has ended or was set inactive; it is left out of the plan. */
export interface AcademicItem { id: string; title: string; due?: TimedOrDate; submissionState?: 'unsubmitted' | 'submitted' | 'graded' | 'missing'; completed?: boolean; mainGoalDate?: DateOnly; courseActive?: boolean; }
export interface Goal { id: string; title: string; priority?: Priority; schedule: GoalSchedule; timeZone: string; pausedAt?: string; snoozedUntil?: string; }
export interface GoalCompletion { goalId: string; occurrenceKey: DateOnly; state: 'completed' | 'skipped'; completedAt?: string; }
export type EventTiming = { kind: 'timed'; startsAt: string; endsAt?: string } | { kind: 'allDay'; startDate: DateOnly; endDateExclusive: DateOnly };
export interface Event { id: string; title: string; timing: EventTiming; }
export interface SavedEvent { eventId: string; includedInPlan: boolean; }
export interface PlanItem { key: string; kind: 'academic' | 'personalTask' | 'goal' | 'event'; entityId: string; occurrenceKey?: DateOnly; title: string; schedule?: TimedOrDate; due?: TimedOrDate; state: TaskState; isMainGoal: boolean; priority?: Priority; }
export interface TodayInput { date: DateOnly; timeZone: string; now: string; personalTasks: PersonalTask[]; academicItems: AcademicItem[]; goals: Goal[]; goalCompletions: GoalCompletion[]; events: Event[]; savedEvents: SavedEvent[]; }
export interface TodayPlan { items: PlanItem[]; upcoming: PlanItem[]; campusEvents: Event[]; }

const priorityRank: Record<Priority, number> = { high: 0, medium: 1, low: 2 };
const plainDate = (date: DateOnly) => Temporal.PlainDate.from(date);
const zonedStart = (date: DateOnly, timeZone: string) => plainDate(date).toZonedDateTime({ timeZone, plainTime: Temporal.PlainTime.from('00:00') });
export const dayBounds = (date: DateOnly, timeZone: string): { start: string; end: string } => { const start = zonedStart(date, timeZone); return { start: start.toInstant().toString(), end: start.add({ days: 1 }).toInstant().toString() }; };
export const localDateAt = (instant: string, timeZone: string): DateOnly => Temporal.Instant.from(instant).toZonedDateTimeISO(timeZone).toPlainDate().toString();
/** Explicit wall-clock input must identify one instant; reject DST gaps and overlaps. */
export const instantAtLocalTime = (date: DateOnly, time: string, timeZone: string): string =>
  Temporal.PlainDateTime.from(`${date}T${time}`).toZonedDateTime(timeZone, { disambiguation: 'reject' }).toInstant().toString();
export const localClockAt = (instant: string, timeZone: string): { date: DateOnly; time: string } => {
  const local = Temporal.Instant.from(instant).toZonedDateTimeISO(timeZone);
  return { date: local.toPlainDate().toString(), time: local.toPlainTime().toString({ smallestUnit: 'minute' }) };
};
export const overlapsDay = (startAt: string, endAt: string | undefined, date: DateOnly, timeZone: string): boolean => {
  const bounds = dayBounds(date, timeZone); const start = Temporal.Instant.from(startAt); const end = Temporal.Instant.from(endAt ?? startAt);
  if (Temporal.Instant.compare(start, end) === 0) return Temporal.Instant.compare(start, Temporal.Instant.from(bounds.start)) >= 0 && Temporal.Instant.compare(start, Temporal.Instant.from(bounds.end)) < 0;
  return Temporal.Instant.compare(start, Temporal.Instant.from(bounds.end)) < 0 && Temporal.Instant.compare(end, Temporal.Instant.from(bounds.start)) > 0;
};
const compareDate = (a: DateOnly, b: DateOnly) => Temporal.PlainDate.compare(plainDate(a), plainDate(b));
const mondayOf = (date: Temporal.PlainDate) => date.subtract({ days: date.dayOfWeek - 1 });
/**
 * Weekly intervals count Monday-based calendar weeks from the week of the first
 * selected weekday on or after the anchor. "Every 2 weeks on Monday and Friday"
 * therefore keeps both days in the same week, even when the anchor falls between them.
 * A single weekday still starts on the next matching day, then repeats every N weeks.
 */
const occursOn = (recurrence: Recurrence | undefined, anchor: DateOnly | undefined, date: DateOnly): boolean => {
  if (!recurrence) return anchor === date;
  if (!anchor || compareDate(date, anchor) < 0) return false;
  if (recurrence.frequency === 'daily') return plainDate(anchor).until(plainDate(date), { largestUnit: 'days' }).days % (recurrence.interval ?? 1) === 0;
  if (!recurrence.weekdays.length || !recurrence.weekdays.includes(plainDate(date).dayOfWeek)) return false;
  let origin = plainDate(anchor);
  for (let step = 0; step < 7 && !recurrence.weekdays.includes(origin.dayOfWeek); step++) origin = origin.add({ days: 1 });
  if (!recurrence.weekdays.includes(origin.dayOfWeek)) return false;
  const weeks = mondayOf(origin).until(mondayOf(plainDate(date)), { largestUnit: 'days' }).days / 7;
  return weeks % (recurrence.interval ?? 1) === 0;
};
/** Recurring task dates use the account timezone; scheduled takes precedence as the anchor. */
export const taskAnchorDate = (task: Pick<PersonalTask, 'scheduled' | 'due'>, timeZone: string): DateOnly | undefined => {
  const anchor = task.scheduled ?? task.due;
  return anchor?.kind === 'instant' ? localDateAt(anchor.at, timeZone) : anchor?.date;
};
export const taskOccursOn = (task: Pick<PersonalTask, 'recurrence' | 'scheduled' | 'due'>, date: DateOnly, timeZone: string): boolean =>
  occursOn(task.recurrence, taskAnchorDate(task, timeZone), date);
export const addCalendarDays = (date: DateOnly, days: number): DateOnly => plainDate(date).add({ days }).toString();
/** Shift the template's local wall times, preserving deadline offsets and DST semantics. */
export const taskOccurrenceTiming = (task: PersonalTask, date: DateOnly, timeZone: string): Pick<PersonalTask, 'scheduled' | 'due'> => {
  const anchor = taskAnchorDate(task, timeZone);
  if (!task.recurrence || !anchor) return { scheduled: task.scheduled, due: task.due };
  const days = plainDate(anchor).until(plainDate(date), { largestUnit: 'days' }).days;
  const shift = (value: TimedOrDate | undefined): TimedOrDate | undefined => !value ? undefined : value.kind === 'date'
    ? { kind: 'date', date: addCalendarDays(value.date, days) }
    : { kind: 'instant', at: Temporal.Instant.from(value.at).toZonedDateTimeISO(timeZone).add({ days }).toInstant().toString() };
  return { scheduled: shift(task.scheduled), due: shift(task.due) };
};
/** Current account day follows the goal's current local date; non-current
 * account-day views retain their existing account-midnight projection. */
export const goalOccurrenceDate = (goalTimeZone: string, date: DateOnly, accountTimeZone: string, now: string): DateOnly =>
  localDateAt(date === localDateAt(now, accountTimeZone) ? now : zonedStart(date, accountTimeZone).toInstant().toString(), goalTimeZone);
export const goalOccursOn = (goal: Goal, date: DateOnly): boolean => goal.schedule.kind === 'daily' ? true : goal.schedule.kind === 'weekly' ? goal.schedule.weekdays.includes(plainDate(date).dayOfWeek) : false;
/** Monday–Sunday progress through the supplied date in the goal's own timezone.
 * Count completed occurrence dates once; skips and future dates do not count.
 */
export const weeklyGoalProgress = (goal: Pick<Goal, 'id' | 'schedule'>, history: Pick<GoalCompletion, 'goalId' | 'occurrenceKey' | 'state'>[], date: DateOnly): { weekStart: DateOnly; endExclusive: DateOnly; completed: number; target: number; reached: boolean } | undefined => {
  if (goal.schedule.kind !== 'weeklyTarget') return undefined;
  const day = plainDate(date); const start = day.subtract({ days: day.dayOfWeek - 1 });
  const completedDates = new Set(history.filter(row => row.goalId === goal.id && row.state === 'completed'
    && compareDate(row.occurrenceKey, start.toString()) >= 0 && compareDate(row.occurrenceKey, date) <= 0).map(row => row.occurrenceKey));
  const completed = completedDates.size; const target = goal.schedule.target;
  return { weekStart: start.toString(), endExclusive: start.add({ days: 7 }).toString(), completed, target, reached: completed >= target };
};
export const isOverdue = (due: TimedOrDate | undefined, now: string, timeZone: string, terminal = false): boolean => {
  if (!due || terminal) return false;
  if (due.kind === 'instant') return Temporal.Instant.compare(Temporal.Instant.from(due.at), Temporal.Instant.from(now)) < 0;
  return compareDate(due.date, localDateAt(now, timeZone)) < 0;
};
export const wasOverdueBeforeDay = (due: TimedOrDate | undefined, date: DateOnly, timeZone: string): boolean => {
  if (!due) return false;
  return compareDate(due.kind === 'date' ? due.date : localDateAt(due.at, timeZone), date) < 0;
};
export const temporalState = (input: { due?: TimedOrDate; scheduled?: TimedOrDate; completedAt?: string; snoozedUntil?: string; submissionState?: AcademicItem['submissionState']; now: string; date: DateOnly; timeZone: string }): TaskState => {
  if (input.completedAt) return 'completed'; if (input.submissionState === 'graded') return 'graded'; if (input.submissionState === 'submitted') return 'submitted';
  if (isOverdue(input.due, input.now, input.timeZone, false)) return 'overdue';
  if (input.snoozedUntil && Temporal.Instant.compare(Temporal.Instant.from(input.snoozedUntil), Temporal.Instant.from(input.now)) > 0) return 'snoozed';
  const relevant = input.scheduled ?? input.due;
  return relevant && (relevant.kind === 'date' ? relevant.date === input.date : localDateAt(relevant.at, input.timeZone) === input.date) ? 'today' : 'upcoming';
};
export const reminderFireAt = (target: TimedOrDate, leadMinutes: number, timeZone: string): string => {
  const occurrence = target.kind === 'instant' ? Temporal.Instant.from(target.at) : zonedStart(target.date, timeZone).toInstant();
  return occurrence.subtract({ minutes: leadMinutes }).toString();
};
/** Explicit configuration stays unchanged; snooze is a lower bound for delivery. */
export const reminderAfterSnooze = (fireAt: string, snoozedUntil?: string | null): string => !snoozedUntil
  || Temporal.Instant.compare(Temporal.Instant.from(snoozedUntil), Temporal.Instant.from(fireAt)) <= 0 ? fireAt : snoozedUntil;
/** Delay delivery to the end of account-local quiet hours; source intent is unchanged.
 * The interval includes its start and excludes its end. Equal/missing bounds disable it.
 * Temporal's compatible disambiguation shifts a nonexistent DST end time forward.
 */
export const reminderAfterQuietHours = (fireAt: string, timeZone: string, start: string | null, end: string | null): string => {
  if (!start || !end || start === end) return fireAt;
  const local = Temporal.Instant.from(fireAt).toZonedDateTimeISO(timeZone);
  const time = local.toPlainTime();
  const afterStart = Temporal.PlainTime.compare(time, Temporal.PlainTime.from(start)) >= 0;
  const beforeEnd = Temporal.PlainTime.compare(time, Temporal.PlainTime.from(end)) < 0;
  const overnight = start > end;
  if (!(overnight ? afterStart || beforeEnd : afterStart && beforeEnd)) return fireAt;
  const date = local.toPlainDate().add({ days: overnight && afterStart ? 1 : 0 });
  const endLocal = date.toPlainDateTime(Temporal.PlainTime.from(end));
  const earliest = endLocal.toZonedDateTime(timeZone).toInstant();
  // In the repeated fall-back hour, the first end may precede the fire instant.
  // Pick the later end in that case so delaying never moves delivery backwards.
  return (Temporal.Instant.compare(earliest, Temporal.Instant.from(fireAt)) < 0
    ? endLocal.toZonedDateTime(timeZone, { disambiguation: 'later' }).toInstant() : earliest).toString();
};
export const allDayEventOverlapsDay = (startDate: DateOnly, endDateExclusive: DateOnly, date: DateOnly): boolean => compareDate(startDate, date) <= 0 && compareDate(date, endDateExclusive) < 0;
const inDay = (value: TimedOrDate | undefined, date: DateOnly, zone: string) => value ? value.kind === 'date' ? value.date === date : localDateAt(value.at, zone) === date : false;
const timestamp = (item: PlanItem, zone: string): string | undefined => { const value = item.schedule ?? item.due; return value?.kind === 'instant' ? value.at : value?.kind === 'date' ? zonedStart(value.date, zone).toInstant().toString() : undefined; };
const sortItems = (zone: string) => (a: PlanItem, b: PlanItem): number => {
  if (a.isMainGoal !== b.isMainGoal) return a.isMainGoal ? -1 : 1;
  if ((a.state === 'overdue') !== (b.state === 'overdue')) return a.state === 'overdue' ? -1 : 1;
  const aTimed = (a.schedule ?? a.due)?.kind === 'instant', bTimed = (b.schedule ?? b.due)?.kind === 'instant';
  if (aTimed !== bTimed) return aTimed ? -1 : 1;
  const at = timestamp(a, zone), bt = timestamp(b, zone);
  if (at && bt) { const order = Temporal.Instant.compare(at, bt); if (order) return order; }
  const p = (a.priority ? priorityRank[a.priority] : 3) - (b.priority ? priorityRank[b.priority] : 3); return p || a.key.localeCompare(b.key);
};
export const composeToday = (input: TodayInput): TodayPlan => {
  const items: PlanItem[] = [];
  const upcoming: PlanItem[] = [];
  const add = (item: PlanItem, today: boolean) => (today ? items : upcoming).push(item);
  for (const task of input.personalTasks) {
    if (task.recurrence) {
      // Each occurrence has its own identity and deadline. Never carry the template's
      // old deadline onto an off-schedule date or use series-level completedAt.
      const occurrenceDates = new Set<DateOnly>();
      const anchor = taskAnchorDate(task, input.timeZone);
      const dueDate = task.due?.kind === 'instant' ? localDateAt(task.due.at, input.timeZone) : task.due?.date;
      const deadlineOffset = anchor && dueDate ? plainDate(anchor).until(plainDate(dueDate), { largestUnit: 'days' }).days : 0;
      for (let offset = 0; offset <= 7; offset++) {
        const date = addCalendarDays(input.date, offset);
        occurrenceDates.add(date);
        // Also check the occurrence due on this day, scheduled deadlineOffset days earlier.
        if (deadlineOffset) occurrenceDates.add(addCalendarDays(date, -deadlineOffset));
      }
      for (const occurrenceDate of occurrenceDates) {
        if (!taskOccursOn(task, occurrenceDate, input.timeZone)) continue;
        const timing = taskOccurrenceTiming(task, occurrenceDate, input.timeZone);
        const completed = task.completedOccurrenceKeys?.includes(occurrenceDate) ?? false;
        const item: PlanItem = {
          key: `personalTask:${task.id}:${occurrenceDate}`, kind: 'personalTask', entityId: task.id,
          occurrenceKey: occurrenceDate, title: task.title, schedule: timing.scheduled, due: timing.due,
          state: temporalState({ ...task, ...timing, completedAt: completed ? input.now : undefined,
            now: input.now, date: input.date, timeZone: input.timeZone }),
          isMainGoal: task.mainGoalDate === occurrenceDate && occurrenceDate === input.date, priority: task.priority,
        };
        add(item, occurrenceDate === input.date || inDay(timing.due, input.date, input.timeZone));
      }
      continue;
    }
    const completed = Boolean(task.completedAt);
    const today = inDay(task.scheduled, input.date, input.timeZone) || inDay(task.due, input.date, input.timeZone) || task.mainGoalDate === input.date || Boolean(task.completedAt && localDateAt(task.completedAt, input.timeZone) === input.date) || (!completed && wasOverdueBeforeDay(task.due, input.date, input.timeZone));
    add({ key: `personalTask:${task.id}`, kind: 'personalTask', entityId: task.id, title: task.title,
      schedule: task.scheduled, due: task.due,
      state: temporalState({ ...task, now: input.now, date: input.date, timeZone: input.timeZone }),
      isMainGoal: task.mainGoalDate === input.date, priority: task.priority }, today);
  }
  for (const academic of input.academicItems) {
    if (academic.courseActive === false) continue;
    const terminal = academic.completed || academic.submissionState === 'submitted' || academic.submissionState === 'graded';
    const today = inDay(academic.due, input.date, input.timeZone) || (!terminal && wasOverdueBeforeDay(academic.due, input.date, input.timeZone)) || academic.mainGoalDate === input.date;
    add({ key: `academic:${academic.id}`, kind: 'academic', entityId: academic.id, title: academic.title, due: academic.due, state: academic.completed ? 'completed' : temporalState({ ...academic, now: input.now, date: input.date, timeZone: input.timeZone }), isMainGoal: academic.mainGoalDate === input.date }, today);
  }
  for (const goal of input.goals) {
    const goalDate = goalOccurrenceDate(goal.timeZone, input.date, input.timeZone, input.now);
    if (!goal.pausedAt && goalOccursOn(goal, goalDate)) {
      const completion = input.goalCompletions.find(c => c.goalId === goal.id && c.occurrenceKey === goalDate);
      const snoozed = Boolean(goal.snoozedUntil && Temporal.Instant.compare(Temporal.Instant.from(goal.snoozedUntil), Temporal.Instant.from(input.now)) > 0);
      items.push({ key: `goal:${goal.id}:${goalDate}`, kind: 'goal', entityId: goal.id, occurrenceKey: goalDate, title: goal.title, state: completion?.state === 'completed' ? 'completed' : completion?.state === 'skipped' ? 'skipped' : snoozed ? 'snoozed' : 'today', isMainGoal: false, priority: goal.priority });
    }
  }
  const savedIds = new Set(input.savedEvents.filter(s => s.includedInPlan).map(s => s.eventId)); const campusEvents: Event[] = [];
  for (const event of input.events) { const overlaps = event.timing.kind === 'timed' ? overlapsDay(event.timing.startsAt, event.timing.endsAt, input.date, input.timeZone) : allDayEventOverlapsDay(event.timing.startDate, event.timing.endDateExclusive, input.date); if (overlaps) { if (savedIds.has(event.id)) items.push({ key: `event:${event.id}`, kind: 'event', entityId: event.id, title: event.title, schedule: event.timing.kind === 'timed' ? { kind: 'instant', at: event.timing.startsAt } : { kind: 'date', date: event.timing.startDate }, state: 'today', isMainGoal: false }); else campusEvents.push(event); } }
  const latestUpcoming = plainDate(input.date).add({ days: 7 });
  const upcomingSort = (a: PlanItem, b: PlanItem) => {
    const at = timestamp({ ...a, schedule: a.due ?? a.schedule }, input.timeZone);
    const bt = timestamp({ ...b, schedule: b.due ?? b.schedule }, input.timeZone);
    return (at && bt ? Temporal.Instant.compare(at, bt) : at ? -1 : bt ? 1 : 0) || a.key.localeCompare(b.key);
  };
  return { items: items.sort(sortItems(input.timeZone)), upcoming: upcoming.filter(x => x.state === 'upcoming' && (() => { const value = x.due ?? x.schedule; const dueDate = value?.kind === 'date' ? plainDate(value.date) : value?.kind === 'instant' ? plainDate(localDateAt(value.at, input.timeZone)) : undefined; return !!dueDate && Temporal.PlainDate.compare(dueDate, plainDate(input.date)) > 0 && Temporal.PlainDate.compare(dueDate, latestUpcoming) <= 0; })()).sort(upcomingSort), campusEvents: campusEvents.sort((a, b) => { const left = a.timing.kind === 'timed' ? a.timing.startsAt : zonedStart(a.timing.startDate, input.timeZone).toInstant().toString(); const right = b.timing.kind === 'timed' ? b.timing.startsAt : zonedStart(b.timing.startDate, input.timeZone).toInstant().toString(); return Temporal.Instant.compare(left, right) || a.id.localeCompare(b.id); }) };
};

/** Actual timing in a half-open instant range; all-day dates use the reader's zone. */
export const eventStartInstant = (timing: EventTiming, timeZone: string): string => timing.kind === 'timed'
  ? timing.startsAt : dayBounds(timing.startDate, timeZone).start;
export const eventOverlapsRange = (timing: EventTiming, from: string | undefined, through: string | undefined, timeZone: string): boolean => {
  const start = eventStartInstant(timing, timeZone);
  const end = timing.kind === 'timed' ? timing.endsAt ?? start : dayBounds(timing.endDateExclusive, timeZone).start;
  const point = Temporal.Instant.compare(start, end) === 0;
  return (!through || Temporal.Instant.compare(start, through) < 0)
    && (!from || Temporal.Instant.compare(point ? start : end, from) >= (point ? 0 : 1));
};

/** Academic date-only deadlines have no chosen delivery time. Retain intent upstream.
 * Lead minutes are elapsed time, not wall-clock days (including across DST). */
export const academicReminderFireAt = (due: TimedOrDate | null | undefined, leadMinutes: number | null,
  submissionState: string | null | undefined, active = true): string | null => {
  if (leadMinutes === null || !active || due?.kind !== 'instant'
    || submissionState === 'submitted' || submissionState === 'graded') return null;
  const fireAt = Temporal.Instant.from(due.at).subtract({ minutes: leadMinutes }).toString();
  // Extreme lead times can precede year 0000. Such elapsed delivery cannot be
  // represented by the four-digit-year wire format and must not poison reads.
  return /^\d{4}-/.test(fireAt) ? fireAt : null;
};
