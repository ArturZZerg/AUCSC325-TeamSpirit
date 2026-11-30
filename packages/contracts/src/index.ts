import { z } from 'zod';

export const idSchema = z.string().uuid();
export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD').refine(value => {
  const [year, month, day] = value.split('-').map(Number);
  const candidate = new Date(0);
  candidate.setUTCFullYear(year, month - 1, day);
  return candidate.getUTCFullYear() === year && candidate.getUTCMonth() === month - 1 && candidate.getUTCDate() === day;
}, 'Expected a valid calendar date');
/** Wire instants are canonical UTC values. Local wall-clock values must be paired with an IANA zone before the boundary. */
export const instantSchema = z.string().datetime({ offset: false });
export const timeZoneSchema = z.string().min(1).max(100).refine(value => { try { Intl.DateTimeFormat(undefined, { timeZone: value }); return true; } catch { return false; } }, 'Expected an IANA time zone');
export const prioritySchema = z.enum(['low', 'medium', 'high']);
export const categorySchema = z.enum(['university', 'personal', 'health', 'fitness', 'work', 'social', 'other']);
export const recurrenceSchema = z.discriminatedUnion('frequency', [
  z.object({ frequency: z.literal('daily'), interval: z.number().int().positive().max(365).default(1) }),
  z.object({ frequency: z.literal('weekly'), weekdays: z.array(z.number().int().min(1).max(7)).min(1), interval: z.number().int().positive().max(52).default(1) }),
]);
export const scheduleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('date'), date: dateSchema }),
  z.object({ kind: z.literal('instant'), at: instantSchema }),
]);
// New explicit reminder intent needs a delivery instant. Read schemas retain
// date-only legacy configuration so existing records and offline caches work.
const explicitReminderInputSchema = z.object({ kind: z.literal('instant'), at: instantSchema });
export const dueSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('date'), date: dateSchema }),
  z.object({ kind: z.literal('instant'), at: instantSchema }),
]);
export const userSchema = z.object({ id: idSchema, email: z.string().email(), displayName: z.string().min(1).max(100), timeZone: timeZoneSchema, createdAt: instantSchema });
const recoveryEmailSchema = z.string().max(320).trim().toLowerCase().email().max(254);
export const registerRequestSchema = z.object({ email: recoveryEmailSchema, password: z.string().min(12).max(128), displayName: z.string().min(1).max(100), timeZone: timeZoneSchema }).strict();
export const loginRequestSchema = z.object({ email: recoveryEmailSchema, password: z.string().min(1).max(128) }).strict();
export const passwordRecoveryRequestSchema = z.object({ email: recoveryEmailSchema }).strict();
export const passwordResetRequestSchema = z.object({
  email: recoveryEmailSchema,
  code: z.string().max(80).trim().transform(value => value.replace(/[ \t\r\n-]/g, '').toUpperCase()).pipe(z.string().regex(/^[0-9A-F]{30}$/, 'Enter the full code from your email.')),
  newPassword: z.string().min(12).max(128),
}).strict();
export const passwordRecoveryCapabilitySchema = z.object({ available: z.boolean(), expiresInMinutes: z.literal(15) }).strict();
export const passwordRecoveryAcceptedSchema = z.object({ accepted: z.literal(true) }).strict();
export const passwordResetResultSchema = z.object({ reset: z.literal(true) }).strict();
export const sessionSchema = z.object({ accessToken: z.string().min(1), expiresAt: instantSchema, user: userSchema });
/** Public metadata for an authenticated session; bearer tokens are never returned. */
export const accountSessionSchema = z.object({ id: idSchema, createdAt: instantSchema, expiresAt: instantSchema, current: z.boolean() }).strict();
export const accountSessionsSchema = z.object({ sessions: z.array(accountSessionSchema) }).strict();
export const accountSessionRevokedSchema = z.object({ revoked: z.literal(true) }).strict();
export const verificationRequiredSchema = z.object({ verificationRequired: z.literal(true), codeRequested: z.boolean(), expiresInMinutes: z.literal(15) }).strict();
export const authResultSchema = z.union([sessionSchema.strict(), verificationRequiredSchema]);
export const authCapabilitySchema = z.object({ registration: z.enum(['preview', 'verified', 'closed']), verificationAvailable: z.boolean() }).strict();
export const emailVerificationRequestSchema = loginRequestSchema;
export const emailVerificationConfirmSchema = emailVerificationRequestSchema.extend({ code: passwordResetRequestSchema.shape.code }).strict();
export const emailVerificationResultSchema = z.object({ verified: z.literal(true) }).strict();

/** One step of a one-time task. Steps are edited through item endpoints, never the task PATCH. */
export const checklistItemSchema = z.object({ id: idSchema, title: z.string().trim().min(1).max(240), done: z.boolean() }).strict();
export const checklistLimit = 30;
export const createChecklistItemSchema = z.object({ id: idSchema, title: z.string().trim().min(1, 'Enter a step.').max(240) }).strict();
export const updateChecklistItemSchema = z.object({ title: z.string().trim().min(1, 'Enter a step.').max(240).optional(), done: z.boolean().optional() }).strict()
  .refine(value => value.title !== undefined || value.done !== undefined, 'Provide a step change.');
export const personalTaskSchema = z.object({ id: idSchema, studyPlanId: idSchema.nullable().optional(), title: z.string().trim().min(1).max(240), description: z.string().max(10_000).nullable(), priority: prioritySchema, category: categorySchema, due: dueSchema.nullable(), scheduled: scheduleSchema.nullable(), recurrence: recurrenceSchema.nullable(), reminder: scheduleSchema.nullable(), estimatedMinutes: z.number().int().positive().max(1440).nullable(), completedAt: instantSchema.nullable(), snoozedUntil: instantSchema.nullable(), mainGoalDate: dateSchema.nullable(), checklist: z.array(checklistItemSchema).max(checklistLimit).optional(), courseId: idSchema.nullable().optional(), createdAt: instantSchema, updatedAt: instantSchema });
export const createPersonalTaskSchema = personalTaskSchema.pick({ title: true, description: true, priority: true, category: true, due: true, scheduled: true, recurrence: true, reminder: true, estimatedMinutes: true, courseId: true }).extend({ reminder: explicitReminderInputSchema.nullable() }).partial({ description: true, priority: true, category: true, due: true, scheduled: true, recurrence: true, reminder: true, estimatedMinutes: true, courseId: true });
/** Initial steps and optional retry identity; checklist edits still use item endpoints. */
export const createPersonalTaskRequestSchema = createPersonalTaskSchema.extend({
  checklist: z.array(createChecklistItemSchema).max(checklistLimit).optional(),
  requestKey: z.string().min(16).max(120).regex(/^[A-Za-z0-9-]+$/).optional(),
});
export const updatePersonalTaskSchema = createPersonalTaskSchema.partial().strict();
/** Template steps are copied as new, incomplete task checklist items when used. */
export const createTaskTemplateSchema = createPersonalTaskSchema.pick({ title: true, description: true, estimatedMinutes: true }).extend({
  checklist: z.array(createChecklistItemSchema.shape.title).max(checklistLimit).optional(),
}).strict();
export const updateTaskTemplateSchema = createTaskTemplateSchema.partial().strict();
export const taskTemplateSchema = createTaskTemplateSchema.extend({
  id: idSchema, description: personalTaskSchema.shape.description,
  estimatedMinutes: personalTaskSchema.shape.estimatedMinutes,
  checklist: z.array(createChecklistItemSchema.shape.title).max(checklistLimit),
  createdAt: instantSchema, updatedAt: instantSchema,
});
export const taskQuerySchema = z.object({
  search: z.string().trim().max(240).optional(),
  category: categorySchema.optional(),
  completed: z.enum(['true', 'false']).optional(),
}).strict();
export const completePersonalTaskSchema = z.object({ completed: z.boolean(), occurrenceKey: dateSchema.optional() }).strict();
export const snoozePersonalTaskSchema = z.object({ until: instantSchema });
export const setMainGoalSchema = z.object({ date: dateSchema.nullable() });

export const courseColorSchema = z.enum(['moss', 'blue', 'plum', 'coral', 'gold', 'teal', 'slate', 'rose']);
export const manualCourseSource = 'manual' as const;
export const manualCourseLimit = 40;
/** Per-account caps on created records (#241). Generous for real use; they bound list and Today reads. */
export const personalTaskLimit = 10_000;
export const goalLimit = 100;
export const classScheduleLimit = 100;
/** Active (unarchived) plans; archived plans are kept. */
export const studyPlanLimit = 100;
export const manualAcademicItemLimit = 2_000;
export const userFoodLimit = 300;
export const userProgramLimit = 50;
export const userExerciseLimit = 500;
const percent = (max: number) => z.number().finite().min(0).max(max).transform(value => Math.round(value * 10) / 10);
/** Largest share an assessment can have inside a group (Canvas uses points possible). */
export const groupedWeightMax = 10000;
/** Set by Canvas sync (ADR 024). The sync owns title, score and group; the student may override the weight. */
const canvasAssessmentLinkSchema = z.object({ externalId: z.string().min(1).max(100), pointsPossible: z.number().positive().max(groupedWeightMax), weightEdited: z.boolean() }).strict();
/** `weight` is Canvas's own group weight (null when the course grades by points), kept so an edit can be reset. */
const canvasGroupLinkSchema = z.object({ externalId: z.string().min(1).max(100), weight: z.number().min(0).max(100).nullable(), weightEdited: z.boolean() }).strict();
/**
 * A weighted part of a course grade; score is a percent, null until graded.
 * Ungrouped, weight is a percent of the course. In a group, weight is the
 * assessment's share of that group, and 0 leaves it out of the grade.
 */
export const assessmentSchema = z.object({ id: idSchema, title: z.string().trim().min(1).max(240), weight: z.number().min(0).max(groupedWeightMax), score: z.number().min(0).max(150).nullable(),
  groupId: idSchema.nullable().optional(), canvas: canvasAssessmentLinkSchema.optional() }).strict();
/** A set of assessments sharing one course weight. A null weight shares whatever the explicit weights leave, by assessment weight (points). */
export const assessmentGroupSchema = z.object({ id: idSchema, title: z.string().trim().min(1).max(240), weight: z.number().min(0).max(100).nullable(),
  canvas: canvasGroupLinkSchema.optional() }).strict();
/** Assessments a student can add by hand; Canvas sync may add more up to courseAssessmentMax. */
export const assessmentLimit = 30;
export const courseAssessmentMax = 430;
export const assessmentGroupLimit = 40;
const assessmentTitle = z.string().trim().min(1, 'Enter an assessment name.').max(120, 'Keep the name within 120 characters.');
const assessmentWeight = percent(groupedWeightMax);
const assessmentScore = percent(150).nullable();
/** Ungrouped weights are percents of the course: above 0 and at most 100. */
const ungroupedWeight = (value: { weight?: number; groupId?: string | null }, ctx: z.RefinementCtx) => {
  if (value.weight === undefined || value.groupId) return;
  if (value.weight <= 0) ctx.addIssue({ code: 'custom', path: ['weight'], message: 'Enter a weight above 0%.' });
  else if (value.weight > 100) ctx.addIssue({ code: 'custom', path: ['weight'], message: 'Enter a weight of 100% or less.' });
};
export const createAssessmentSchema = z.object({ id: idSchema, title: assessmentTitle, weight: assessmentWeight, score: assessmentScore.optional(),
  groupId: idSchema.nullable().optional() }).strict().superRefine(ungroupedWeight);
/** `resetWeight` returns a Canvas assessment to the weight Canvas gives it. */
export const updateAssessmentSchema = z.object({ title: assessmentTitle.optional(), weight: assessmentWeight.optional(), score: assessmentScore.optional(),
  groupId: idSchema.nullable().optional(), resetWeight: z.literal(true).optional() }).strict()
  .refine(value => Object.values(value).some(field => field !== undefined), 'Provide an assessment change.')
  .refine(value => !(value.resetWeight && value.weight !== undefined), 'Either set a weight or reset it, not both.');
const groupTitle = z.string().trim().min(1, 'Enter a group name.').max(120, 'Keep the name within 120 characters.');
const groupWeight = percent(100).nullable();
export const createAssessmentGroupSchema = z.object({ id: idSchema, title: groupTitle, weight: groupWeight }).strict();
export const updateAssessmentGroupSchema = z.object({ title: groupTitle.optional(), weight: groupWeight.optional(), resetWeight: z.literal(true).optional() }).strict()
  .refine(value => Object.values(value).some(field => field !== undefined), 'Provide a group change.')
  .refine(value => !(value.resetWeight && value.weight !== undefined), 'Either set a weight or reset it, not both.');
// source/color are optional so caches written before manual courses still parse.
export const courseSchema = z.object({ id: idSchema, externalId: z.string().min(1), name: z.string().min(1), code: z.string().nullable(), active: z.boolean(),
  source: z.string().min(1).optional(), color: courseColorSchema.nullable().optional(),
  assessments: z.array(assessmentSchema).max(courseAssessmentMax).optional(), assessmentGroups: z.array(assessmentGroupSchema).max(assessmentGroupLimit).optional(),
  targetGrade: z.number().int().min(0).max(100).nullable().optional() });
const courseName = z.string().trim().min(1, 'Enter a course name.').max(120, 'Keep the name within 120 characters.');
const courseCode = z.string().trim().max(20, 'Keep the code within 20 characters.').transform(value => value || null).nullable();
/** Student-created course. The client supplies the ID so a retried create is recognised. */
export const createCourseSchema = z.object({ id: idSchema, name: courseName, code: courseCode.optional(), color: courseColorSchema.nullable().optional() }).strict();
export const updateCourseSchema = z.object({ name: courseName.optional(), code: courseCode.optional(), color: courseColorSchema.nullable().optional(), active: z.boolean().optional(),
  targetGrade: z.number().int('Enter a whole-number target.').min(0).max(100, 'Enter a target from 0 to 100.').nullable().optional() })
  .strict().refine(value => Object.values(value).some(field => field !== undefined), 'Provide a course change.');
export const academicItemSchema = z.object({ id: idSchema, courseId: idSchema.nullable(), title: z.string().min(1), kind: z.enum(['assignment', 'quiz', 'exam', 'discussion', 'planner']), due: dueSchema.nullable(), submissionState: z.enum(['unsubmitted', 'submitted', 'graded', 'missing']).nullable(), source: z.string().min(1), externalId: z.string().min(1), mainGoalDate: dateSchema.nullable(), updatedAt: instantSchema });
export const manualAcademicSource = 'manual' as const;
export const studySessionDraftSchema = z.object({
  title: z.string().trim().min(1).max(240), scheduled: scheduleSchema,
  estimatedMinutes: z.number().int().min(1).max(180),
}).strict();
export const createStudyPlanSchema = z.object({
  requestKey: z.string().min(16).max(120).regex(/^[A-Za-z0-9-]+$/),
  academicItemId: idSchema, title: z.string().trim().min(1).max(240),
  sessions: studySessionDraftSchema.array().min(1).max(12),
}).strict();
export const studyPlanSchema = z.object({
  id: idSchema, title: z.string().min(1).max(240), academicItemId: idSchema.nullable(),
  academicItem: academicItemSchema.nullable(), deadlineWhenPlanned: dueSchema.nullable(),
  createdAt: instantSchema, archivedAt: instantSchema.nullable().optional(), tasks: personalTaskSchema.array(),
}).superRefine((plan, context) => {
  if ((plan.academicItem?.id ?? null) !== plan.academicItemId) context.addIssue({ code: 'custom', path: ['academicItem'], message: 'Coursework identity does not match this plan.' });
  if (plan.tasks.some(task => task.studyPlanId !== plan.id || task.recurrence)) context.addIssue({ code: 'custom', path: ['tasks'], message: 'Sessions must belong to this plan and must not repeat.' });
  if (new Set(plan.tasks.map(task => task.id)).size !== plan.tasks.length) context.addIssue({ code: 'custom', path: ['tasks'], message: 'Session identities must be unique.' });
});
export const updateStudyPlanSchema = z.object({ title: z.string().trim().min(1).max(240).optional(), archived: z.boolean().optional() })
  .strict().refine(value => value.title !== undefined || value.archived !== undefined, 'Provide a name or archive change.');
export type CreateStudyPlan = z.infer<typeof createStudyPlanSchema>;
export type StudyPlan = z.infer<typeof studyPlanSchema>;
export const createManualAcademicItemSchema = z.object({
  title: z.string().trim().min(1).max(240), kind: academicItemSchema.shape.kind,
  courseId: idSchema.nullable().optional(), due: dueSchema.nullable().optional(),
}).strict();
export const updateManualAcademicItemSchema = createManualAcademicItemSchema.partial().extend({
  submissionState: z.enum(['unsubmitted', 'submitted']).optional(),
}).strict().refine(value => Object.values(value).some(field => field !== undefined), 'Provide at least one change');

export const goalScheduleSchema = z.discriminatedUnion('kind', [z.object({ kind: z.literal('daily') }), z.object({ kind: z.literal('weekly'), weekdays: z.array(z.number().int().min(1).max(7)).min(1) }), z.object({ kind: z.literal('weeklyTarget'), target: z.number().int().positive().max(7) })]);
/** An ended goal pause in goal-local dates, inclusive (ADR 030). */
export const goalPauseSchema = z.object({ from: dateSchema, through: dateSchema }).strict().refine(value => value.from <= value.through, 'A pause ends on or after its start.');
export const goalPauseLimit = 50;
export const goalSchema = z.object({ id: idSchema, title: z.string().trim().min(1).max(240), category: categorySchema, schedule: goalScheduleSchema, timeZone: timeZoneSchema, reminder: scheduleSchema.nullable(), pausedAt: instantSchema.nullable(), pauses: z.array(goalPauseSchema).max(goalPauseLimit).default([]), snoozedUntil: instantSchema.nullable(), createdAt: instantSchema, updatedAt: instantSchema });
export const createGoalSchema = goalSchema.pick({ title: true, category: true, schedule: true, timeZone: true, reminder: true }).extend({ reminder: explicitReminderInputSchema.nullable() }).partial({ category: true, reminder: true });
export const updateGoalSchema = createGoalSchema.partial();
export const goalCompletionSchema = z.object({ id: idSchema, goalId: idSchema, occurrenceKey: dateSchema, state: z.enum(['completed', 'skipped']), completedAt: instantSchema.nullable(), createdAt: instantSchema });
export const completeGoalSchema = z.object({ occurrenceKey: dateSchema, state: z.enum(['completed', 'skipped']) }).strict();
export const pauseGoalSchema = z.object({ paused: z.boolean() }).strict();
export const snoozeGoalSchema = z.object({ until: instantSchema }).strict();

export const eventSchema = z.object({ id: idSchema, title: z.string().min(1), description: z.string().nullable(), category: z.string().nullable(), source: z.string().min(1), externalId: z.string().min(1), timing: z.discriminatedUnion('kind', [z.object({ kind: z.literal('timed'), startsAt: instantSchema, endsAt: instantSchema.nullable() }), z.object({ kind: z.literal('allDay'), startDate: dateSchema, endDateExclusive: dateSchema })]), location: z.string().nullable(), url: z.string().url().nullable() });
export const savedEventSchema = z.object({ eventId: idSchema, includedInPlan: z.boolean(), reminder: scheduleSchema.nullable(), savedAt: instantSchema });
// Optional metadata keeps older cached event reads usable without inventing saved state.
export const campusEventSchema = eventSchema.extend({ saved: z.boolean().optional(), includedInPlan: z.boolean().optional(), savedReminder: scheduleSchema.nullable().optional() }).superRefine((event, context) => {
  if (event.saved !== true && event.savedReminder != null) context.addIssue({ code: 'custom', path: ['savedReminder'], message: 'Reminder configuration requires a saved event.' });
  if (event.saved === false && event.includedInPlan === true) context.addIssue({ code: 'custom', path: ['includedInPlan'], message: 'Plan inclusion requires a saved event.' });
});
export const saveEventSchema = z.object({ includedInPlan: z.boolean().default(false), reminder: scheduleSchema.nullable().optional() });
export const updateSavedEventSchema = saveEventSchema.partial();
export type CampusEvent = z.infer<typeof campusEventSchema>;
export const campusSourceSchema = z.object({
  source: z.string().regex(/^campus:[a-zA-Z0-9._-]{1,100}$/), name: z.string().min(1).max(240),
  website: z.string().url().refine(value => value.startsWith('https://')),
  availability: z.enum(['available', 'stale', 'unavailable']), lastSuccessfulAt: instantSchema.nullable(),
  coverage: z.object({ from: dateSchema, through: dateSchema, timeZone: timeZoneSchema }).strict()
    .refine(value => value.from < value.through).nullable(),
}).strict().superRefine((source, context) => {
  if ((source.lastSuccessfulAt === null) !== (source.coverage === null)
    || (source.availability !== 'unavailable' && !source.lastSuccessfulAt))
    context.addIssue({ code: 'custom', message: 'Source freshness needs successful coverage.' });
});
export const campusSourcesSchema = z.object({ generatedAt: instantSchema, sources: campusSourceSchema.array() }).strict()
  .refine(value => new Set(value.sources.map(source => source.source)).size === value.sources.length, 'Source identities must be unique.');
export type CampusSourceStatus = z.infer<typeof campusSourceSchema>;

export const wellnessEntrySchema = z.object({ id: idSchema, date: dateSchema, mood: z.number().int().min(1).max(5).nullable(), energy: z.number().int().min(1).max(5).nullable(), stress: z.number().int().min(1).max(5).nullable(), note: z.string().max(2_000).nullable(), createdAt: instantSchema });
export const createWellnessEntrySchema = wellnessEntrySchema.pick({ date: true, mood: true, energy: true, stress: true, note: true });
export const localTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:MM');
const notificationPreferencesFields = z.object({ academicEnabled: z.boolean(), personalEnabled: z.boolean(), goalEnabled: z.boolean(), eventEnabled: z.boolean(), dailyOverviewEnabled: z.boolean(), quietHoursStart: localTimeSchema.nullable(), quietHoursEnd: localTimeSchema.nullable() });
const pairedQuietHours = (value: { quietHoursStart?: string | null; quietHoursEnd?: string | null }) =>
  (value.quietHoursStart === undefined && value.quietHoursEnd === undefined)
  || (value.quietHoursStart === null && value.quietHoursEnd === null)
  || (typeof value.quietHoursStart === 'string' && typeof value.quietHoursEnd === 'string');
const quietHoursPairError = { message: 'Provide both quiet-hours times, or clear both with null.', path: ['quietHoursEnd'] };
export const notificationPreferencesSchema = notificationPreferencesFields.refine(pairedQuietHours, quietHoursPairError);
/** Category-only patches remain independent; quiet hours are changed as a pair. */
export const updateNotificationPreferencesSchema = notificationPreferencesFields.partial().refine(pairedQuietHours, quietHoursPairError);
export const reminderSchema = z.object({ id: idSchema, targetKind: z.enum(['personalTask', 'goal', 'savedEvent', 'academicItem']), targetId: idSchema, occurrenceKey: dateSchema.nullable(), fireAt: instantSchema, enabled: z.boolean() });

/** How this deployment can connect Canvas: a personal access token held by the API (ADR 019), development fixtures, or not at all. */
export const canvasConnectModeSchema = z.enum(['token', 'fixture', 'unavailable']);
export const canvasConnectionStatusSchema = z.object({ connected: z.boolean(), connectMode: canvasConnectModeSchema, baseUrl: z.string().url().nullable(), externalAccountId: z.string().nullable(), lastSuccessfulSyncAt: instantSchema.nullable(), lastSyncAttemptAt: instantSchema.nullable(), lastError: z.string().nullable() });
/** A Canvas site address and a personal access token. The token goes to the API only and is never returned. */
export const canvasTokenConnectSchema = z.object({ baseUrl: z.string().trim().min(1).max(200), accessToken: z.string().trim().min(20).max(400).regex(/^[!-~]+$/, 'Paste the token exactly as Canvas shows it') }).strict();
export type CanvasConnectionStatus = z.infer<typeof canvasConnectionStatusSchema>;
export type CanvasTokenConnect = z.infer<typeof canvasTokenConnectSchema>;
export const canvasSyncResultSchema = z.object({ startedAt: instantSchema, finishedAt: instantSchema, coursesUpdated: z.number().int().nonnegative(), academicItemsUpdated: z.number().int().nonnegative(), eventsUpdated: z.number().int().nonnegative(), status: z.enum(['succeeded', 'failed']) });
export const sourceFreshnessSchema = z.object({ lastSuccessfulSyncAt: instantSchema.nullable(), availability: z.enum(['available', 'stale', 'unavailable', 'notConnected']), coveredFrom: dateSchema.nullable(), coveredThrough: dateSchema.nullable() });

export const dailyPlanItemSchema = z.object({ key: z.string().min(1), kind: z.enum(['academic', 'personalTask', 'goal', 'event']), entityId: idSchema, occurrenceKey: dateSchema.nullable(), title: z.string(), schedule: scheduleSchema.nullable(), due: dueSchema.nullable(), state: z.enum(['upcoming', 'today', 'completed', 'overdue', 'skipped', 'snoozed', 'submitted', 'graded']), isMainGoal: z.boolean(), priority: prioritySchema.nullable(), allowedActions: z.array(z.enum(['complete', 'uncomplete', 'skip', 'snooze', 'open', 'save'])) });
export const todayResponseSchema = z.object({ date: dateSchema, timeZone: timeZoneSchema, generatedAt: instantSchema, sourceStatus: sourceFreshnessSchema, items: z.array(dailyPlanItemSchema), upcoming: z.array(dailyPlanItemSchema), campusEvents: z.array(eventSchema) });
export const taskCompletionSchema = z.object({ taskId: idSchema, occurrenceKey: dateSchema, completedAt: instantSchema });
/** Inclusive local-date window for reproducing the persisted Today read model at capturedAt.
 * Includes all open overdue work and records needed for each day's seven-day upcoming list.
 * This is database coverage, NOT a claim that an external source has synchronized this window.
 * Consumers must also retain sourceStatus and must not treat an out-of-window date as empty.
 */
export const snapshotCoverageSchema = z.object({
  from: dateSchema, through: dateSchema,
  includesOverdue: z.literal(true), basis: z.literal('persisted'),
}).refine(value => value.from <= value.through, 'Coverage end precedes start');
export const offlineSnapshotSchema = z.object({
  accountId: idSchema, capturedAt: instantSchema, timeZone: timeZoneSchema,
  coverage: snapshotCoverageSchema, sourceStatus: sourceFreshnessSchema,
  courses: z.array(courseSchema), academicItems: z.array(academicItemSchema),
  personalTasks: z.array(personalTaskSchema), taskCompletions: z.array(taskCompletionSchema),
  goals: z.array(goalSchema), goalCompletions: z.array(goalCompletionSchema),
  events: z.array(eventSchema), savedEvents: z.array(savedEventSchema),
});
export const todayQuerySchema = z.object({ date: dateSchema.optional() });

export type User = z.infer<typeof userSchema>; export type PersonalTask = z.infer<typeof personalTaskSchema>; export type Goal = z.infer<typeof goalSchema>; export type GoalCompletion = z.infer<typeof goalCompletionSchema>; export type AcademicItem = z.infer<typeof academicItemSchema>; export type Event = z.infer<typeof eventSchema>; export type Reminder = z.infer<typeof reminderSchema>; export type DailyPlanItem = z.infer<typeof dailyPlanItemSchema>; export type TodayResponse = z.infer<typeof todayResponseSchema>; export type OfflineSnapshot = z.infer<typeof offlineSnapshotSchema>;
export type AccountSession = z.infer<typeof accountSessionSchema>;

export type TaskCompletion = z.infer<typeof taskCompletionSchema>;
export type SnapshotCoverage = z.infer<typeof snapshotCoverageSchema>;

/** Half-open event range. Date boundaries are local midnight in the account zone. */
const eventRangeBoundarySchema = z.union([dateSchema, instantSchema]).refine(value => dateSchema.safeParse(value.slice(0, 10)).success, 'Invalid calendar date');
export const eventQuerySchema = z.object({
  from: eventRangeBoundarySchema.optional(), through: eventRangeBoundarySchema.optional(),
  category: z.string().trim().min(1).max(240).optional(),
}).strict();

// Explicit relative intent; null clears configuration. Bounded by PostgreSQL Int.
export const configureAcademicReminderSchema = z.object({ leadMinutes: z.number().int().min(0).max(2147483647).nullable() }).strict();
export const academicReminderConfigurationSchema = configureAcademicReminderSchema.extend({ academicItemId: idSchema });

export * from './classes';
export * from './focus';
export * from './account';
export * from './wellness-journal';
export * from './gym';
export * from './nutrition';
