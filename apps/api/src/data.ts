import { eventRange, selectEvents, storedEventWindow, withoutRepeatedListings } from './integrations/events/event-query';
import { createHash, randomUUID } from 'node:crypto';
import { assessmentGroupLimit, assessmentLimit, courseAssessmentMax, createAssessmentGroupSchema, createAssessmentSchema, updateAssessmentGroupSchema, updateAssessmentSchema, createCourseSchema, createManualAcademicItemSchema, goalLimit, goalPauseLimit, manualAcademicItemLimit, manualCourseLimit, personalTaskLimit, manualCourseSource, updateCourseSchema, updateManualAcademicItemSchema, manualAcademicSource } from '@campusflow/contracts';
import { createTaskTemplateSchema, taskTemplateSchema, updateTaskTemplateSchema } from '@campusflow/contracts';
import { campusEventSchema } from '@campusflow/contracts';
import { BadRequestException, Body, ConflictException, Controller, Delete, Get, Injectable, NotFoundException, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { checklistItemSchema, checklistLimit, createChecklistItemSchema, createPersonalTaskRequestSchema, updateChecklistItemSchema } from '@campusflow/contracts';
import { Prisma, type TaskTemplate } from '@prisma/client';
import { z } from 'zod';
import { configureAcademicReminderSchema, academicReminderConfigurationSchema, dueSchema, eventQuerySchema, pauseGoalSchema, taskQuerySchema, academicItemSchema, completeGoalSchema, completePersonalTaskSchema, courseSchema, createGoalSchema, createPersonalTaskSchema, eventSchema, goalCompletionSchema, goalSchema, notificationPreferencesSchema, personalTaskSchema, reminderSchema, saveEventSchema, savedEventSchema, setMainGoalSchema, snoozeGoalSchema, snoozePersonalTaskSchema, updateGoalSchema, updateNotificationPreferencesSchema, updatePersonalTaskSchema, updateSavedEventSchema } from '@campusflow/contracts';
import { AuthGuard, CurrentUser, RequestUser, ZodPipe, lockAccountForLimit, lockAccountRecords, parseUuid, toIso } from './common';
import { PrismaService } from './prisma.service';
import { AssessmentRow, checkGrades, Grades, GroupRow, readGrades, withGroup } from './course-grades';
import { academicReminderFireAt, addCalendarDays, goalOccursOn, localDateAt, reminderAfterSnooze, taskOccursOn } from '@campusflow/domain';

const asJson = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;
/** Account deletion guard plus an exclusive course row lock for read-modify-write edits. */
async function lockCourse(tx: Prisma.TransactionClient, userId: string, id: string) {
  await lockAccountRecords(tx, userId);
  await tx.$queryRaw`SELECT "id" FROM "Course" WHERE "id" = ${id}::uuid AND "userId" = ${userId}::uuid FOR UPDATE`;
}
/** A task may reference only the caller's own course; null clears it. */
async function ownedCourseId(tx: Prisma.TransactionClient, userId: string, courseId: string | null | undefined) {
  if (courseId && !await tx.course.findFirst({ where: { id: courseId, userId }, select: { id: true } })) throw new NotFoundException('Course not found');
}
const checklistOf = (task: { checklist?: Prisma.JsonValue }) => z.array(checklistItemSchema).parse(task.checklist ?? []);
const taskDto = (r:{id:string;title:string;description:string|null;priority:string;category:string;due:Prisma.JsonValue|null;scheduled:Prisma.JsonValue|null;recurrence:Prisma.JsonValue|null;reminder:Prisma.JsonValue|null;estimatedMinutes:number|null;completedAt:Date|null;snoozedUntil:Date|null;mainGoalDate:string|null;createdAt:Date;updatedAt:Date}) => personalTaskSchema.parse({...r,completedAt:r.completedAt?.toISOString()??null,snoozedUntil:r.snoozedUntil?.toISOString()??null,createdAt:toIso(r.createdAt),updatedAt:toIso(r.updatedAt)});
/** Ended pauses, oldest first (ADR 030). */
export const goalPausesInclude = { pauses: { select: { fromDate: true, throughDate: true }, orderBy: [{ fromDate: 'asc' as const }, { id: 'asc' as const }] } };
export const pauseDto = (rows: { fromDate: string; throughDate: string }[] | undefined) => (rows ?? []).map(row => ({ from: row.fromDate, through: row.throughDate }));
const goalDto = (r:{id:string;title:string;category:string;schedule:Prisma.JsonValue;timeZone:string;reminder:Prisma.JsonValue|null;pausedAt:Date|null;snoozedUntil:Date|null;createdAt:Date;updatedAt:Date;pauses?:{fromDate:string;throughDate:string}[]}) => goalSchema.parse({...r,pauses:pauseDto(r.pauses),pausedAt:r.pausedAt?.toISOString()??null,snoozedUntil:r.snoozedUntil?.toISOString()??null,createdAt:toIso(r.createdAt),updatedAt:toIso(r.updatedAt)});
const eventDto = (r:{id:string;title:string;description:string|null;category:string|null;source:string;externalId:string;timing:Prisma.JsonValue;location:string|null;url:string|null}) => eventSchema.parse(r);
const isExplicitReminder = (reminder: unknown): reminder is { kind: 'instant'; at: string } => Boolean(reminder && typeof reminder === 'object' && 'kind' in reminder && reminder.kind === 'instant' && 'at' in reminder && typeof reminder.at === 'string');
// Boundary-validated instants are UTC. Normalize spelling only for hashing,
// preserving fractional precision rather than truncating through JavaScript Date.
const canonicalTaskTime = (value: z.infer<typeof dueSchema> | null | undefined) => value?.kind === 'instant'
  ? { kind: 'instant', at: value.at.replace(/T(\d{2}:\d{2})Z$/, 'T$1:00Z')
    .replace(/(\.\d*?[1-9])0+Z$/, '$1Z').replace(/\.0+Z$/, 'Z') } : value ?? null;

@Injectable() export class ReminderService {
  constructor(private readonly prisma:PrismaService) {}
  // Share Main Goal's order: User row before any course/academic/reminder writes.
  // Canvas takes its sync advisory lock first; no User-lock holder requests it.
  async lockAcademicReminders(userId: string, tx: Prisma.TransactionClient): Promise<void> {
    await lockMainGoalAccount(tx, userId);
  }
  // The owned row lock also serializes null-occurrence reminder creation with
  // academic updates. PostgreSQL nullable unique keys alone allow duplicates.
  async lockAcademicItem(userId: string, id: string, tx: Prisma.TransactionClient): Promise<void> {
    await tx.$queryRaw`SELECT "id" FROM "AcademicItem" WHERE "id" = ${id}::uuid AND "userId" = ${userId}::uuid FOR NO KEY UPDATE`;
  }
  async reconcileAcademicItem(userId: string, id: string, tx: Prisma.TransactionClient): Promise<void> {
    await this.lockAcademicItem(userId, id, tx);
    const item = await tx.academicItem.findFirst({ where: { id, userId }, include: { course: true } });
    if (!item) throw new NotFoundException('Academic item not found');
    const where = { userId, targetKind: 'academicItem', targetId: id, academicItemId: id };
    if (item.reminderLeadMinutes === null) {
      await tx.reminder.deleteMany({ where });
      return;
    }
    const fireAt = academicReminderFireAt(dueSchema.nullable().parse(item.due), item.reminderLeadMinutes,
      item.submissionState, item.course?.active ?? true);
    const existing = await tx.reminder.findFirst({ where });
    if (!fireAt) {
      await tx.reminder.updateMany({ where: { ...where, enabled: true }, data: { enabled: false } });
    } else if (!existing) {
      await tx.reminder.create({ data: { ...where, fireAt: new Date(fireAt) } });
    } else if (!existing.enabled || existing.fireAt.getTime() !== Date.parse(fireAt)) {
      await tx.reminder.update({ where: { id: existing.id }, data: { fireAt: new Date(fireAt), enabled: true } });
    }
  }
  async replace(userId:string,targetKind:string,targetId:string,reminder:unknown, tx:Prisma.TransactionClient = this.prisma, notBefore?: Date | null):Promise<void> {
    await tx.reminder.deleteMany({where:{userId,targetKind,targetId}});
    if (isExplicitReminder(reminder)) await tx.reminder.create({data:{userId,targetKind,targetId,fireAt:new Date(reminderAfterSnooze(reminder.at, notBefore?.toISOString())),...(targetKind==='personalTask'?{personalTaskId:targetId}:targetKind==='goal'?{goalId:targetId}:targetKind==='savedEvent'?{savedEventUserId:userId,savedEventEventId:targetId}:{})}});
  }
  async postpone(userId: string, targetKind: string, targetId: string, reminder: unknown, until: Date, tx: Prisma.TransactionClient): Promise<void> {
    if (!isExplicitReminder(reminder)) { await this.replace(userId, targetKind, targetId, null, tx); return; }
    // Change only existing enabled intent, retaining its ID and never advancing it.
    await tx.reminder.updateMany({ where: { userId, targetKind, targetId, enabled: true, fireAt: { lt: until } }, data: { fireAt: until } });
  }
}

// All Main Goal writers acquire the same account row before reading/clearing either
// table. NO KEY UPDATE allows unrelated foreign-key inserts to proceed.
// READ COMMITTED then sees the preceding selector's committed changes.
async function lockMainGoalAccount(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId}::uuid FOR NO KEY UPDATE`;
}
async function clearMainGoal(tx: Prisma.TransactionClient, userId: string, date: string): Promise<void> {
  await tx.personalTask.updateMany({ where: { userId, mainGoalDate: date }, data: { mainGoalDate: null } });
  await tx.academicItem.updateMany({ where: { userId, mainGoalDate: date }, data: { mainGoalDate: null } });
}
const taskTiming = (task: { recurrence: unknown; due: unknown; scheduled: unknown }) => ({
  recurrence: createPersonalTaskSchema.shape.recurrence.parse(task.recurrence) ?? undefined,
  due: createPersonalTaskSchema.shape.due.parse(task.due) ?? undefined,
  scheduled: createPersonalTaskSchema.shape.scheduled.parse(task.scheduled) ?? undefined,
});
function validateTaskAnchor(task: { recurrence?: unknown; due?: unknown; scheduled?: unknown }): void {
  if (task.recurrence && !task.due && !task.scheduled) throw new BadRequestException('Recurring tasks require a scheduled date or deadline');
}
/**
 * Repeating tasks cannot carry a reminder (#184). Only a request that creates the
 * combination is refused, so legacy repeating tasks with a stored reminder stay
 * editable and their reminder stays clearable.
 */
function validateTaskReminder(change: { recurrence?: unknown; reminder?: unknown }, result: { recurrence: unknown; reminder: unknown }): void {
  if ((change.reminder != null && result.recurrence) || (change.recurrence != null && result.reminder != null))
    throw new BadRequestException('Repeating tasks cannot have reminders. Use a one-time task for a reminder.');
}

const taskTemplateDto = (template: TaskTemplate) => taskTemplateSchema.parse({
  id: template.id, title: template.title, description: template.description,
  estimatedMinutes: template.estimatedMinutes, checklist: template.checklist,
  createdAt: toIso(template.createdAt), updatedAt: toIso(template.updatedAt),
});

@Controller('task-templates') @UseGuards(AuthGuard) export class TaskTemplatesController {
  constructor(private readonly prisma: PrismaService) {}

  @Get() async list(@CurrentUser() u: RequestUser) {
    return (await this.prisma.taskTemplate.findMany({ where: { userId: u.id },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }] })).map(taskTemplateDto);
  }

  @Post() async create(@CurrentUser() u: RequestUser,
    @Body(new ZodPipe(createTaskTemplateSchema)) b: z.infer<typeof createTaskTemplateSchema>) {
    const template = await this.prisma.taskTemplate.create({ data: {
      userId: u.id, title: b.title, description: b.description ?? null,
      estimatedMinutes: b.estimatedMinutes ?? null, checklist: b.checklist ?? [],
    } });
    return taskTemplateDto(template);
  }

  @Delete(':id') async remove(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string) {
    const result = await this.prisma.taskTemplate.deleteMany({ where: { id, userId: u.id } });
    if (!result.count) throw new NotFoundException('Template not found');
    return { deleted: true };
  }

  @Patch(':id') async update(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string,
    @Body(new ZodPipe(updateTaskTemplateSchema)) b: z.infer<typeof updateTaskTemplateSchema>) {
    try {
      const template = await this.prisma.taskTemplate.update({ where: { id, userId: u.id }, data: b });
      return taskTemplateDto(template);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') throw new NotFoundException('Template not found');
      throw error;
    }
  }
}

@Controller('tasks') @UseGuards(AuthGuard) export class TasksController {
  constructor(private readonly prisma: PrismaService, private readonly reminders: ReminderService) {}

  @Get() async list(@CurrentUser() u: RequestUser, @Query(new ZodPipe(taskQuerySchema)) query: z.infer<typeof taskQuerySchema>) {
    const { search, category, completed } = query;
    const where: Prisma.PersonalTaskWhereInput = {
      userId: u.id,
      ...(search ? { OR: [{ title: { contains: search, mode: 'insensitive' } }, { description: { contains: search, mode: 'insensitive' } }] } : {}),
      ...(category ? { category } : {}),
      ...(completed === 'true' ? { completedAt: { not: null } } : completed === 'false' ? { completedAt: null } : {}),
    };
    return (await this.prisma.personalTask.findMany({ where, orderBy: { updatedAt: 'desc' } })).map(taskDto);
  }

  @Post() async create(@CurrentUser() u: RequestUser, @Body(new ZodPipe(createPersonalTaskRequestSchema)) b: z.infer<typeof createPersonalTaskRequestSchema>) {
    validateTaskAnchor(b);
    validateTaskReminder(b, { recurrence: b.recurrence, reminder: b.reminder });
    if (b.recurrence && b.checklist?.length) throw new BadRequestException('Repeating tasks can’t have steps. Add steps to a one-time task.');
    if (b.checklist && new Set(b.checklist.map(step => step.id)).size !== b.checklist.length) throw new BadRequestException('Checklist step IDs must be unique.');
    // Zod normalizes nested object field order. Defaults/nulls match persisted
    // task semantics, so omitted defaults and reordered JSON replay identically.
    const requestHash = createHash('sha256').update(JSON.stringify({ title: b.title, description: b.description ?? null,
      priority: b.priority ?? 'medium', category: b.category ?? 'personal', due: canonicalTaskTime(b.due), scheduled: canonicalTaskTime(b.scheduled),
      recurrence: b.recurrence ?? null, reminder: canonicalTaskTime(b.reminder), estimatedMinutes: b.estimatedMinutes ?? null,
      ...(b.courseId ? { courseId: b.courseId } : {}),
      ...(b.checklist ? { checklist: b.checklist } : {}) })).digest('hex');
    return this.prisma.$transaction(async tx => {
      // Serialize account-scoped creation (retries and the task limit), following Focus/StudyPlan.
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${u.id}::uuid FOR UPDATE`;
      await ownedCourseId(tx, u.id, b.courseId);
      if (b.requestKey) {
        const existing = await tx.taskCreationRequest.findUnique({ where: { userId_requestKey: { userId: u.id, requestKey: b.requestKey } } });
        if (existing) {
          if (existing.requestHash !== requestHash) throw new ConflictException('This save key belongs to a different task.');
          const task = existing.taskId ? await tx.personalTask.findFirst({ where: { id: existing.taskId, userId: u.id } }) : null;
          if (!task) throw new ConflictException('This task was deleted. Check Tasks before creating another.');
          return taskDto(task);
        }
      }
      if (await tx.personalTask.count({ where: { userId: u.id } }) >= personalTaskLimit) throw new BadRequestException(`You can keep up to ${personalTaskLimit} tasks. Delete finished tasks to add more.`);
      const task = await tx.personalTask.create({ data: {
        userId: u.id, title: b.title, description: b.description ?? null,
        ...(b.checklist ? { checklist: asJson(b.checklist.map(step => ({ ...step, done: false }))) } : {}),
        priority: b.priority ?? 'medium', category: b.category ?? 'personal',
        due: b.due ? asJson(b.due) : Prisma.JsonNull, scheduled: b.scheduled ? asJson(b.scheduled) : Prisma.JsonNull,
        recurrence: b.recurrence ? asJson(b.recurrence) : Prisma.JsonNull,
        reminder: b.reminder ? asJson(b.reminder) : Prisma.JsonNull, estimatedMinutes: b.estimatedMinutes ?? null, courseId: b.courseId ?? null,
      } });
      await this.reminders.replace(u.id, 'personalTask', task.id, b.reminder, tx);
      if (b.requestKey) await tx.taskCreationRequest.create({ data: { userId: u.id, requestKey: b.requestKey, requestHash, taskId: task.id } });
      return taskDto(task);
    });
  }

  @Get(':id') async get(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string) {
    return taskDto(await this.owned(this.prisma, u.id, id));
  }

  @Patch(':id') async update(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string,
    @Body(new ZodPipe(updatePersonalTaskSchema)) b: z.infer<typeof updatePersonalTaskSchema>) {
    return this.prisma.$transaction(async tx => {
      await this.lockTask(tx, u.id, id);
      const existing = await this.owned(tx, u.id, id);
      if (existing.studyPlanId && b.recurrence) throw new BadRequestException('Study plan sessions cannot repeat. Create a separate recurring task.');
      await ownedCourseId(tx, u.id, b.courseId);
      if (b.recurrence && checklistOf(existing).length) throw new BadRequestException('Remove this task’s steps before making it repeat.');
      const recurrence = b.recurrence === undefined ? existing.recurrence : b.recurrence;
      validateTaskReminder(b, { recurrence, reminder: b.reminder === undefined ? existing.reminder : b.reminder });
      if (existing.completedAt && !existing.recurrence && recurrence) throw new BadRequestException('Undo completion before making this task repeat');
      validateTaskAnchor({ recurrence,
        due: b.due === undefined ? existing.due : b.due, scheduled: b.scheduled === undefined ? existing.scheduled : b.scheduled });
      const data: Prisma.PersonalTaskUpdateInput = { ...b,
        due: b.due === undefined ? undefined : b.due === null ? Prisma.JsonNull : asJson(b.due),
        scheduled: b.scheduled === undefined ? undefined : b.scheduled === null ? Prisma.JsonNull : asJson(b.scheduled),
        recurrence: b.recurrence === undefined ? undefined : b.recurrence === null ? Prisma.JsonNull : asJson(b.recurrence),
        reminder: b.reminder === undefined ? undefined : b.reminder === null ? Prisma.JsonNull : asJson(b.reminder),
      };
      const task = await tx.personalTask.update({ where: { id }, data });
      if (task.completedAt || b.reminder !== undefined) await this.reminders.replace(u.id, 'personalTask', id, task.completedAt ? null : b.reminder, tx, task.snoozedUntil);
      return taskDto(task);
    });
  }

  @Delete(':id') async remove(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string) {
    const result = await this.prisma.personalTask.deleteMany({ where: { id, userId: u.id } });
    if (!result.count) throw new NotFoundException('Task not found');
    return { deleted: true };
  }

  @Post(':id/complete') async complete(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string,
    @Body(new ZodPipe(completePersonalTaskSchema)) b: z.infer<typeof completePersonalTaskSchema>) {
    return this.prisma.$transaction(async tx => {
      await this.lockTask(tx, u.id, id);
      const task = await this.owned(tx, u.id, id);
      if (task.recurrence) {
        if (!b.occurrenceKey) throw new BadRequestException('A recurring task completion requires an occurrence date');
        if (!taskOccursOn(taskTiming(task), b.occurrenceKey, u.timeZone)) {
          throw new BadRequestException('A valid scheduled occurrence date is required');
        }
        const key = { userId: u.id, taskId: id, occurrenceKey: b.occurrenceKey };
        if (b.completed) await tx.taskCompletion.upsert({ where: { userId_taskId_occurrenceKey: key }, create: key, update: {} });
        else await tx.taskCompletion.deleteMany({ where: key });
        return taskDto(task);
      }
      if (b.occurrenceKey !== undefined) throw new BadRequestException('Non-recurring tasks do not accept an occurrence date');
      const updated = await tx.personalTask.update({ where: { id }, data: { completedAt: b.completed ? task.completedAt ?? new Date() : null } });
      // Retain configuration for undo, but remove delivery intent while closed.
      // Retried completion cleans up legacy intent; retried undo keeps its ID.
      if (b.completed || task.completedAt) await this.reminders.replace(u.id, 'personalTask', id, b.completed ? null : task.reminder, tx, task.snoozedUntil);
      return taskDto(updated);
    });
  }

  @Post(':id/snooze') async snooze(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string,
    @Body(new ZodPipe(snoozePersonalTaskSchema)) b: z.infer<typeof snoozePersonalTaskSchema>) {
    return this.prisma.$transaction(async tx => {
      await this.lockTask(tx, u.id, id); const task = await this.owned(tx, u.id, id); const until = new Date(b.until);
      const updated = await tx.personalTask.update({ where: { id }, data: { snoozedUntil: until } });
      await this.reminders.postpone(u.id, 'personalTask', id, task.completedAt ? null : task.reminder, until, tx);
      return taskDto(updated);
    });
  }

  @Post(':id/main-goal') async main(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string,
    @Body(new ZodPipe(setMainGoalSchema)) b: z.infer<typeof setMainGoalSchema>) {
    return this.prisma.$transaction(async tx => {
      await lockMainGoalAccount(tx, u.id);
      await this.lockTask(tx, u.id, id);
      const task = await this.owned(tx, u.id, id);
      if (b.date && task.recurrence && !taskOccursOn(taskTiming(task), b.date, u.timeZone)) {
        throw new BadRequestException('Main Goal date must be a scheduled occurrence');
      }
      if (b.date) await clearMainGoal(tx, u.id, b.date);
      return taskDto(await tx.personalTask.update({ where: { id }, data: { mainGoalDate: b.date } }));
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  // Steps are read-modified-written under the task lock, so concurrent devices
  // cannot lose each other's additions or toggles. Retried adds reuse the step ID.
  @Post(':id/checklist') async addStep(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string,
    @Body(new ZodPipe(createChecklistItemSchema)) b: z.infer<typeof createChecklistItemSchema>) {
    return this.prisma.$transaction(async tx => {
      await this.lockTask(tx, u.id, id);
      const task = await this.owned(tx, u.id, id), steps = checklistOf(task);
      const existing = steps.find(step => step.id === b.id);
      if (existing) {
        if (existing.title !== b.title) throw new ConflictException('This step ID belongs to a different step.');
        return taskDto(task);
      }
      if (task.recurrence) throw new BadRequestException('Repeating tasks can’t have steps. Add steps to a one-time task.');
      if (steps.length >= checklistLimit) throw new BadRequestException(`A task can have up to ${checklistLimit} steps.`);
      return taskDto(await tx.personalTask.update({ where: { id }, data: { checklist: asJson([...steps, { id: b.id, title: b.title, done: false }]) } }));
    });
  }

  @Patch(':id/checklist/:stepId') async updateStep(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string,
    @Param('stepId', new ZodPipe(parseUuid)) stepId: string, @Body(new ZodPipe(updateChecklistItemSchema)) b: z.infer<typeof updateChecklistItemSchema>) {
    return this.prisma.$transaction(async tx => {
      await this.lockTask(tx, u.id, id);
      const task = await this.owned(tx, u.id, id), steps = checklistOf(task);
      if (!steps.some(step => step.id === stepId)) throw new NotFoundException('Step not found');
      const next = steps.map(step => step.id === stepId ? { ...step, ...(b.title !== undefined ? { title: b.title } : {}), ...(b.done !== undefined ? { done: b.done } : {}) } : step);
      return taskDto(await tx.personalTask.update({ where: { id }, data: { checklist: asJson(next) } }));
    });
  }

  @Delete(':id/checklist/:stepId') async removeStep(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string,
    @Param('stepId', new ZodPipe(parseUuid)) stepId: string) {
    return this.prisma.$transaction(async tx => {
      await this.lockTask(tx, u.id, id);
      const task = await this.owned(tx, u.id, id), steps = checklistOf(task);
      // A retried delete of an already-removed step returns the current task.
      if (!steps.some(step => step.id === stepId)) return taskDto(task);
      return taskDto(await tx.personalTask.update({ where: { id }, data: { checklist: asJson(steps.filter(step => step.id !== stepId)) } }));
    });
  }

  private async lockTask(tx: Prisma.TransactionClient, userId: string, id: string): Promise<void> {
    await lockAccountRecords(tx, userId);
    await tx.$queryRaw`SELECT "id" FROM "PersonalTask" WHERE "id" = ${id}::uuid AND "userId" = ${userId}::uuid FOR UPDATE`;
  }
  private async owned(db: Prisma.TransactionClient, userId: string, id: string) {
    const task = await db.personalTask.findFirst({ where: { id, userId } });
    if (!task) throw new NotFoundException('Task not found');
    return task;
  }
}

@Controller() @UseGuards(AuthGuard) export class AcademicController {
 constructor(private readonly prisma:PrismaService, private readonly reminders: ReminderService){}
 @Post('academic-items') async create(@CurrentUser() u: RequestUser,
   @Body(new ZodPipe(createManualAcademicItemSchema)) b: z.infer<typeof createManualAcademicItemSchema>) {
   return this.prisma.$transaction(async tx => {
     await this.reminders.lockAcademicReminders(u.id, tx);
     await this.ownedCourse(u.id, b.courseId, tx);
     // lockAcademicReminders holds the account row (NO KEY UPDATE), so this count cannot race.
     if (await tx.academicItem.count({ where: { userId: u.id, source: manualAcademicSource } }) >= manualAcademicItemLimit) throw new BadRequestException(`You can add up to ${manualAcademicItemLimit} coursework items.`);
     const item = await tx.academicItem.create({ data: { userId: u.id, source: manualAcademicSource,
       externalId: randomUUID(), title: b.title, kind: b.kind, courseId: b.courseId ?? null,
       due: b.due ? asJson(b.due) : Prisma.JsonNull, submissionState: 'unsubmitted' } });
     return academicItemSchema.parse({ ...item, updatedAt: toIso(item.updatedAt) });
   }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
 }
 @Patch('academic-items/:id') async update(@CurrentUser() u: RequestUser,
   @Param('id', new ZodPipe(parseUuid)) id: string,
   @Body(new ZodPipe(updateManualAcademicItemSchema)) b: z.infer<typeof updateManualAcademicItemSchema>) {
   return this.prisma.$transaction(async tx => {
     await this.ownedManual(u.id, id, tx);
     await this.ownedCourse(u.id, b.courseId, tx);
     const item = await tx.academicItem.update({ where: { id }, data: { ...b,
       due: b.due === undefined ? undefined : b.due === null ? Prisma.JsonNull : asJson(b.due),
       ...(b.submissionState === 'submitted' ? { mainGoalDate: null } : {}) } });
     await this.reminders.reconcileAcademicItem(u.id, id, tx);
     return academicItemSchema.parse({ ...item, updatedAt: toIso(item.updatedAt) });
   }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
 }
 @Delete('academic-items/:id') async remove(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string) {
   return this.prisma.$transaction(async tx => {
     await this.ownedManual(u.id, id, tx);
     await tx.reminder.deleteMany({ where: { userId: u.id, targetKind: 'academicItem', targetId: id } });
     await tx.academicItem.delete({ where: { id } });
     return { deleted: true };
   }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
 }
 private async ownedManual(userId: string, id: string, tx: Prisma.TransactionClient) {
   await this.reminders.lockAcademicReminders(userId, tx);
   await this.reminders.lockAcademicItem(userId, id, tx);
   const item = await tx.academicItem.findFirst({ where: { id, userId, source: manualAcademicSource } });
   if (!item) throw new NotFoundException('Manual coursework not found');
   return item;
 }
 private async ownedCourse(userId: string, courseId: string | null | undefined, tx: Prisma.TransactionClient) {
   if (courseId && !await tx.course.findFirst({ where: { id: courseId, userId } })) throw new NotFoundException('Course not found');
 }
 @Get('academic-items/:id/reminder') async reminder(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string) {
   const item = await this.prisma.academicItem.findFirst({ where: { id, userId: u.id } });
   if (!item) throw new NotFoundException('Academic item not found');
   return academicReminderConfigurationSchema.parse({ academicItemId: id, leadMinutes: item.reminderLeadMinutes });
 }
 @Put('academic-items/:id/reminder') async configureReminder(@CurrentUser() u: RequestUser,
   @Param('id', new ZodPipe(parseUuid)) id: string, @Body(new ZodPipe(configureAcademicReminderSchema)) b: z.infer<typeof configureAcademicReminderSchema>) {
   return this.prisma.$transaction(async tx => {
     await this.reminders.lockAcademicReminders(u.id, tx);
     await this.reminders.lockAcademicItem(u.id, id, tx);
     const item = await tx.academicItem.findFirst({ where: { id, userId: u.id } });
     if (!item) throw new NotFoundException('Academic item not found');
     if (item.reminderLeadMinutes !== b.leadMinutes)
       await tx.academicItem.update({ where: { id }, data: { reminderLeadMinutes: b.leadMinutes } });
     await this.reminders.reconcileAcademicItem(u.id, id, tx);
     return academicReminderConfigurationSchema.parse({ academicItemId: id, leadMinutes: b.leadMinutes });
   }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
 }
 @Get('courses') async courses(@CurrentUser() u:RequestUser){return (await this.prisma.course.findMany({where:{userId:u.id},orderBy:{name:'asc'}})).map(r=>courseSchema.parse(r));}
 // Student-created courses (source "manual"). Imported courses keep their
 // name/code/active state from the integration; only their colour is editable.
 @Post('courses') async createCourse(@CurrentUser() u: RequestUser, @Body(new ZodPipe(createCourseSchema)) b: z.infer<typeof createCourseSchema>) {
   return this.prisma.$transaction(async tx => {
     // Serialize account-scoped creation so retries and the course limit cannot race.
     await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${u.id}::uuid FOR UPDATE`;
     const existing = await tx.course.findUnique({ where: { id: b.id } });
     if (existing) {
       // Another account's course is reported like any missing course (#201). Course IDs
       // are client-generated random UUIDs, so only a caller who already holds that ID can
       // tell it exists, and nothing else about the course is revealed.
       if (existing.userId !== u.id) throw new NotFoundException('Course not found');
       if (existing.source !== manualCourseSource || existing.name !== b.name) throw new ConflictException('This course ID belongs to a different course.');
       return courseSchema.parse(existing);
     }
     if (await tx.course.count({ where: { userId: u.id, source: manualCourseSource } }) >= manualCourseLimit) throw new BadRequestException(`You can add up to ${manualCourseLimit} courses.`);
     return courseSchema.parse(await tx.course.create({ data: { id: b.id, userId: u.id, source: manualCourseSource, externalId: b.id,
       name: b.name, code: b.code ?? null, color: b.color ?? null } }));
   });
 }
 @Patch('courses/:id') async updateCourse(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string, @Body(new ZodPipe(updateCourseSchema)) b: z.infer<typeof updateCourseSchema>) {
   return this.prisma.$transaction(async tx => {
     // Academic writers take User NO KEY UPDATE before Course/AcademicItem.
     // Taking it after the course lock could deadlock a concurrent reassignment.
     if (b.active !== undefined) await this.reminders.lockAcademicReminders(u.id, tx);
     await lockCourse(tx, u.id, id);
     const course = await tx.course.findFirst({ where: { id, userId: u.id } });
     if (!course) throw new NotFoundException('Course not found');
     if (course.source !== manualCourseSource && (b.name !== undefined || b.code !== undefined || b.active !== undefined)) {
       throw new BadRequestException('Imported courses follow Canvas. You can still choose their colour.');
     }
     const updated = await tx.course.update({ where: { id }, data: b });
     if (b.active !== undefined) {
       const items = await tx.academicItem.findMany({ where: { userId: u.id, courseId: id }, select: { id: true }, orderBy: { id: 'asc' } });
       for (const item of items) await this.reminders.reconcileAcademicItem(u.id, item.id, tx);
     }
     return courseSchema.parse(updated);
   }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
 }
 // Assessments and groups are read-modified-written under the account lock (as course edits are).
 // Canvas sync owns the title, score and group of imported rows (ADR 024); students may change their weight.
 @Post('courses/:id/assessments') async addAssessment(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string,
   @Body(new ZodPipe(createAssessmentSchema)) b: z.infer<typeof createAssessmentSchema>) {
   return this.changeGrades(u.id, id, grades => {
     const rows = grades.assessments, existing = rows.find(row => row.id === b.id);
     if (existing) {
       if (existing.title !== b.title || existing.weight !== b.weight || (existing.groupId ?? null) !== (b.groupId ?? null)) throw new ConflictException('This assessment ID belongs to a different assessment.');
       return grades;
     }
     if (rows.filter(row => !row.canvas).length >= assessmentLimit) throw new BadRequestException(`A course can have up to ${assessmentLimit} assessments.`);
     if (rows.length >= courseAssessmentMax) throw new BadRequestException(`A course can have up to ${courseAssessmentMax} assessments, including Canvas.`);
     return { ...grades, assessments: [...rows, withGroup<AssessmentRow>({ id: b.id, title: b.title, weight: b.weight, score: b.score ?? null }, b.groupId)] };
   });
 }
 @Patch('courses/:id/assessments/:assessmentId') async updateAssessment(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string,
   @Param('assessmentId', new ZodPipe(parseUuid)) assessmentId: string, @Body(new ZodPipe(updateAssessmentSchema)) b: z.infer<typeof updateAssessmentSchema>) {
   return this.changeGrades(u.id, id, grades => {
     const row = grades.assessments.find(item => item.id === assessmentId);
     if (!row) throw new NotFoundException('Assessment not found');
     let next: AssessmentRow;
     if (row.canvas) {
       if (b.title !== undefined || b.score !== undefined || b.groupId !== undefined) throw new BadRequestException('This assessment follows Canvas. You can change its weight.');
       next = b.resetWeight ? { ...row, weight: row.canvas.pointsPossible, canvas: { ...row.canvas, weightEdited: false } }
         : b.weight !== undefined ? { ...row, weight: b.weight, canvas: { ...row.canvas, weightEdited: true } } : row;
     } else {
       if (b.resetWeight) throw new BadRequestException('Only Canvas assessments have a Canvas weight to reset.');
       next = withGroup({ ...row, ...(b.title !== undefined && { title: b.title }), ...(b.weight !== undefined && { weight: b.weight }),
         ...(b.score !== undefined && { score: b.score }) }, b.groupId);
     }
     return { ...grades, assessments: grades.assessments.map(item => item.id === assessmentId ? next : item) };
   });
 }
 @Delete('courses/:id/assessments/:assessmentId') async deleteAssessment(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string,
   @Param('assessmentId', new ZodPipe(parseUuid)) assessmentId: string) {
   // Deleting an already-removed assessment returns the current course.
   return this.changeGrades(u.id, id, grades => {
     const row = grades.assessments.find(item => item.id === assessmentId);
     if (!row) return grades;
     if (row.canvas) throw new BadRequestException('Canvas assessments follow Canvas. Set the weight to 0 to leave one out of your grade.');
     return { ...grades, assessments: grades.assessments.filter(item => item.id !== assessmentId) };
   });
 }
 @Post('courses/:id/assessment-groups') async addGroup(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string,
   @Body(new ZodPipe(createAssessmentGroupSchema)) b: z.infer<typeof createAssessmentGroupSchema>) {
   return this.changeGrades(u.id, id, grades => {
     const existing = grades.groups.find(group => group.id === b.id);
     if (existing) {
       if (existing.title !== b.title || existing.weight !== b.weight) throw new ConflictException('This group ID belongs to a different group.');
       return grades;
     }
     if (grades.groups.length >= assessmentGroupLimit) throw new BadRequestException(`A course can have up to ${assessmentGroupLimit} assessment groups.`);
     return { ...grades, groups: [...grades.groups, { id: b.id, title: b.title, weight: b.weight }] };
   });
 }
 @Patch('courses/:id/assessment-groups/:groupId') async updateGroup(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string,
   @Param('groupId', new ZodPipe(parseUuid)) groupId: string, @Body(new ZodPipe(updateAssessmentGroupSchema)) b: z.infer<typeof updateAssessmentGroupSchema>) {
   return this.changeGrades(u.id, id, grades => {
     const group = grades.groups.find(item => item.id === groupId);
     if (!group) throw new NotFoundException('Assessment group not found');
     let next: GroupRow;
     if (group.canvas) {
       if (b.title !== undefined) throw new BadRequestException('This group follows Canvas. You can change its weight.');
       next = b.resetWeight ? { ...group, weight: group.canvas.weight, canvas: { ...group.canvas, weightEdited: false } }
         : b.weight !== undefined ? { ...group, weight: b.weight, canvas: { ...group.canvas, weightEdited: true } } : group;
     } else {
       if (b.resetWeight) throw new BadRequestException('Only Canvas groups have a Canvas weight to reset.');
       next = { ...group, ...(b.title !== undefined && { title: b.title }), ...(b.weight !== undefined && { weight: b.weight }) };
     }
     return { ...grades, groups: grades.groups.map(item => item.id === groupId ? next : item) };
   });
 }
 @Delete('courses/:id/assessment-groups/:groupId') async deleteGroup(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string,
   @Param('groupId', new ZodPipe(parseUuid)) groupId: string) {
   return this.changeGrades(u.id, id, grades => {
     const group = grades.groups.find(item => item.id === groupId);
     if (!group) return grades;
     if (group.canvas) throw new BadRequestException('Canvas groups follow Canvas.');
     if (grades.assessments.some(row => row.groupId === groupId)) throw new ConflictException('Move or delete this group’s assessments first.');
     return { ...grades, groups: grades.groups.filter(item => item.id !== groupId) };
   });
 }
 private changeGrades(userId: string, id: string, change: (grades: Grades) => Grades) {
   return this.prisma.$transaction(async tx => {
     await lockCourse(tx, userId, id);
     const course = await tx.course.findFirst({ where: { id, userId } });
     if (!course) throw new NotFoundException('Course not found');
     const grades = readGrades(course), next = change(grades);
     if (next === grades) return courseSchema.parse(course);
     checkGrades(next, grades);
     return courseSchema.parse(await tx.course.update({ where: { id }, data: { assessments: asJson(next.assessments), assessmentGroups: asJson(next.groups) } }));
   });
 }
 @Delete('courses/:id') async deleteCourse(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string) {
   return this.prisma.$transaction(async tx => {
     await this.reminders.lockAcademicReminders(u.id, tx);
     await lockCourse(tx, u.id, id);
     const course = await tx.course.findFirst({ where: { id, userId: u.id } });
     if (!course) return { deleted: true };
     if (course.source !== manualCourseSource) throw new BadRequestException('Imported courses follow Canvas and can’t be deleted here.');
     // Capture membership while academic writers are excluded. The FK clears
     // courseId; reconcile afterward so eligibility sees the no-course state.
     const items = await tx.academicItem.findMany({ where: { userId: u.id, courseId: id }, select: { id: true }, orderBy: { id: 'asc' } });
     await tx.course.delete({ where: { id } });
     for (const item of items) await this.reminders.reconcileAcademicItem(u.id, item.id, tx);
     return { deleted: true };
   }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
 }
 @Get('academic-items') async items(@CurrentUser() u:RequestUser){return (await this.prisma.academicItem.findMany({where:{userId:u.id},orderBy:{updatedAt:'desc'}})).map(r=>academicItemSchema.parse({...r,updatedAt:toIso(r.updatedAt)}));}
 @Patch('academic-items/:id/main-goal') async main(@CurrentUser() u: RequestUser,
   @Param('id', new ZodPipe(parseUuid)) id: string, @Body(new ZodPipe(setMainGoalSchema)) b: z.infer<typeof setMainGoalSchema>) {
   return this.prisma.$transaction(async tx => {
     await lockMainGoalAccount(tx, u.id);
     await this.reminders.lockAcademicItem(u.id, id, tx);
     const owned = await tx.academicItem.findFirst({ where: { id, userId: u.id } });
     if (!owned) throw new NotFoundException('Academic item not found');
     if (b.date && (owned.submissionState === 'submitted' || owned.submissionState === 'graded')) {
       throw new BadRequestException('Submitted or graded coursework cannot be a Main Goal.');
     }
     if (b.date) await clearMainGoal(tx, u.id, b.date);
     const item = await tx.academicItem.update({ where: { id }, data: { mainGoalDate: b.date } });
     return academicItemSchema.parse({ ...item, updatedAt: toIso(item.updatedAt) });
   }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
 }
}

@Controller('goals') @UseGuards(AuthGuard) export class GoalsController {
 constructor(private readonly prisma: PrismaService, private readonly reminders: ReminderService) {}
 @Get() async list(@CurrentUser() u:RequestUser){return (await this.prisma.goal.findMany({where:{userId:u.id},orderBy:{updatedAt:'desc'},include:goalPausesInclude})).map(goalDto);}
 @Post() async create(@CurrentUser() u: RequestUser, @Body(new ZodPipe(createGoalSchema)) b: z.infer<typeof createGoalSchema>) {
   return this.prisma.$transaction(async tx => {
     await lockAccountForLimit(tx, u.id);
     if (await tx.goal.count({ where: { userId: u.id } }) >= goalLimit) throw new BadRequestException(`You can keep up to ${goalLimit} goals.`);
     const goal = await tx.goal.create({ data: { userId: u.id, title: b.title, category: b.category ?? 'health', schedule: asJson(b.schedule), timeZone: b.timeZone, reminder: b.reminder ? asJson(b.reminder) : Prisma.JsonNull } });
     await this.reminders.replace(u.id, 'goal', goal.id, b.reminder, tx);
     return goalDto(goal);
   });
 }
 @Patch(':id') async update(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string, @Body(new ZodPipe(updateGoalSchema)) b: z.infer<typeof updateGoalSchema>) {
   return this.prisma.$transaction(async tx => {
     await this.lockGoal(tx, u.id, id); await this.owned(u.id, id, tx);
     const data: Prisma.GoalUpdateInput = { ...b, schedule: b.schedule ? asJson(b.schedule) : undefined, reminder: b.reminder === undefined ? undefined : b.reminder === null ? Prisma.JsonNull : asJson(b.reminder) };
     const goal = await tx.goal.update({ where: { id }, data, include: goalPausesInclude });
     if (goal.pausedAt || b.reminder !== undefined) await this.reminders.replace(u.id, 'goal', id, goal.pausedAt ? null : b.reminder, tx, goal.snoozedUntil);
     return goalDto(goal);
   });
 }
 @Delete(':id') async remove(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string) {
   return this.prisma.$transaction(async tx => {
     await this.lockGoal(tx, u.id, id); await this.owned(u.id, id, tx);
     await tx.goal.delete({ where: { id } }); return { deleted: true };
   });
 }
 @Post(':id/complete') async complete(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string,
   @Body(new ZodPipe(completeGoalSchema)) b: z.infer<typeof completeGoalSchema>) {
   return this.prisma.$transaction(async tx => {
     // Serialize against schedule edits and deletion while validating the occurrence.
     await this.lockGoal(tx, u.id, id);
     const record = await tx.goal.findFirst({ where: { id, userId: u.id } });
     if (!record) throw new NotFoundException('Goal not found');
     const goal = goalDto(record);
     if (goal.schedule.kind !== 'weeklyTarget' && !goalOccursOn({ id, title: goal.title, schedule: goal.schedule, timeZone: goal.timeZone }, b.occurrenceKey)) {
       throw new BadRequestException('Date is not a scheduled goal occurrence');
     }
     const key = { userId: u.id, goalId: id, occurrenceKey: b.occurrenceKey };
     const existing = await tx.goalCompletion.findUnique({ where: { userId_goalId_occurrenceKey: key } });
     const completedAt = b.state === 'completed' ? existing?.completedAt ?? new Date() : null;
     const row = await tx.goalCompletion.upsert({ where: { userId_goalId_occurrenceKey: key },
       create: { ...key, state: b.state, completedAt }, update: { state: b.state, completedAt } });
     return goalCompletionSchema.parse({ ...row, completedAt: row.completedAt?.toISOString() ?? null, createdAt: toIso(row.createdAt) });
   });
 }
 @Post(':id/snooze') async snooze(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string, @Body(new ZodPipe(snoozeGoalSchema)) b: z.infer<typeof snoozeGoalSchema>) {
   return this.prisma.$transaction(async tx => {
     await this.lockGoal(tx, u.id, id); const goal = await this.owned(u.id, id, tx); const until = new Date(b.until);
     const updated = await tx.goal.update({ where: { id }, data: { snoozedUntil: until }, include: goalPausesInclude });
     await this.reminders.postpone(u.id, 'goal', id, goal.pausedAt ? null : goal.reminder, until, tx);
     return goalDto(updated);
   });
 }
 @Post(':id/pause') async pause(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string, @Body(new ZodPipe(pauseGoalSchema)) b: z.infer<typeof pauseGoalSchema>) {
   return this.prisma.$transaction(async tx => {
     await this.lockGoal(tx, u.id, id); const existing = await this.owned(u.id, id, tx);
     if (!b.paused && existing.pausedAt) await this.recordPause(tx, u.id, id, existing.pausedAt, existing.timeZone);
     const goal = await tx.goal.update({ where: { id }, data: { pausedAt: b.paused ? existing.pausedAt ?? new Date() : null }, include: goalPausesInclude });
     // Retain configuration while paused; resume once without replacing intent on retries.
     if (b.paused || existing.pausedAt) await this.reminders.replace(u.id, 'goal', id, b.paused ? null : goal.reminder, tx, goal.snoozedUntil);
     return goalDto(goal);
   });
 }
 @Get(':id/history') async history(@CurrentUser() u:RequestUser,@Param('id',new ZodPipe(parseUuid)) id:string){await this.owned(u.id,id);return (await this.prisma.goalCompletion.findMany({where:{userId:u.id,goalId:id},orderBy:{occurrenceKey:'desc'}})).map(r=>goalCompletionSchema.parse({...r,completedAt:r.completedAt?.toISOString()??null,createdAt:toIso(r.createdAt)}));}
 /** Stores the ended pause through yesterday; the resume day is active. Keeps the newest goalPauseLimit rows (ADR 030). */
 private async recordPause(tx: Prisma.TransactionClient, userId: string, goalId: string, pausedAt: Date, timeZone: string): Promise<void> {
   const fromDate = localDateAt(pausedAt.toISOString(), timeZone), throughDate = addCalendarDays(localDateAt(new Date().toISOString(), timeZone), -1);
   if (fromDate > throughDate) return;
   await tx.goalPause.create({ data: { userId, goalId, fromDate, throughDate } });
   const stale = await tx.goalPause.findMany({ where: { goalId }, orderBy: [{ fromDate: 'desc' }, { id: 'desc' }], skip: goalPauseLimit, select: { id: true } });
   if (stale.length) await tx.goalPause.deleteMany({ where: { id: { in: stale.map(row => row.id) } } });
 }
 private async lockGoal(tx: Prisma.TransactionClient, userId: string, id: string): Promise<void> {
   await lockAccountRecords(tx, userId);
   await tx.$queryRaw`SELECT "id" FROM "Goal" WHERE "id" = ${id}::uuid AND "userId" = ${userId}::uuid FOR UPDATE`;
 }
 private async owned(userId: string, id: string, db: Prisma.TransactionClient = this.prisma) {
   const record = await db.goal.findFirst({ where: { id, userId } }); if (!record) throw new NotFoundException('Goal not found'); return record;
 }
}


@Controller('events') @UseGuards(AuthGuard) export class EventsController {
 constructor(private readonly prisma: PrismaService, private readonly reminders: ReminderService) {}
 @Get() async list(@CurrentUser() u: RequestUser, @Query(new ZodPipe(eventQuerySchema)) query: z.infer<typeof eventQuerySchema>) {
   const range = eventRange(query, u.timeZone);
   // Narrow in SQL first (#185); selectEvents still applies the exact local-time overlap.
   const rows = await this.prisma.event.findMany({ where: {
     OR: [{ sourceScope: 'public' }, { sourceScope: `user:${u.id}` }],
     ...(query.category ? { category: query.category } : {}), ...storedEventWindow(range),
   }, include: { savedBy: { where: { userId: u.id } } } });
   return selectEvents(withoutRepeatedListings(rows.map(r => campusEventSchema.parse({ ...eventDto(r), saved: r.savedBy.length > 0, includedInPlan: r.savedBy[0]?.includedInPlan ?? false, savedReminder: r.savedBy[0]?.reminder ?? null }))), range, u.timeZone);
 }
 @Put(':id/saved') async save(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string, @Body(new ZodPipe(saveEventSchema)) b: z.infer<typeof saveEventSchema>) {
   return this.prisma.$transaction(async tx => {
     await lockAccountRecords(tx, u.id); await this.lockEvent(tx, id); await this.event(id, u.id, tx);
     const row = await tx.savedEvent.upsert({ where: { userId_eventId: { userId: u.id, eventId: id } },
       create: { userId: u.id, eventId: id, includedInPlan: b.includedInPlan, reminder: b.reminder ? asJson(b.reminder) : Prisma.JsonNull },
       update: { includedInPlan: b.includedInPlan, reminder: b.reminder === undefined ? undefined : b.reminder === null ? Prisma.JsonNull : asJson(b.reminder) } });
     if (b.reminder !== undefined) await this.reminders.replace(u.id, 'savedEvent', id, b.reminder, tx);
     return savedEventSchema.parse({ ...row, savedAt: toIso(row.savedAt) });
   });
 }
 @Patch(':id/saved') async patch(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string, @Body(new ZodPipe(updateSavedEventSchema)) b: z.infer<typeof updateSavedEventSchema>) {
   return this.prisma.$transaction(async tx => {
     await lockAccountRecords(tx, u.id); await this.lockEvent(tx, id);
     const key = { userId: u.id, eventId: id }; const existing = await tx.savedEvent.findUnique({ where: { userId_eventId: key } });
     if (!existing) throw new NotFoundException('Saved event not found');
     const row = await tx.savedEvent.update({ where: { userId_eventId: key }, data: { includedInPlan: b.includedInPlan, reminder: b.reminder === undefined ? undefined : b.reminder === null ? Prisma.JsonNull : asJson(b.reminder) } });
     if (b.reminder !== undefined) await this.reminders.replace(u.id, 'savedEvent', id, b.reminder, tx);
     return savedEventSchema.parse({ ...row, savedAt: toIso(row.savedAt) });
   });
 }
 @Delete(':id/saved') async unsave(@CurrentUser() u: RequestUser, @Param('id', new ZodPipe(parseUuid)) id: string) {
   return this.prisma.$transaction(async tx => {
     await lockAccountRecords(tx, u.id); await this.lockEvent(tx, id); await tx.savedEvent.deleteMany({ where: { userId: u.id, eventId: id } });
     // Also clean legacy intent that predates the SavedEvent foreign key.
     await this.reminders.replace(u.id, 'savedEvent', id, null, tx); return { deleted: true };
   });
 }
 private async lockEvent(tx: Prisma.TransactionClient, id: string): Promise<void> {
   // Serialize even the first save, and coordinate with provider deletion/reconciliation.
   await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${id}::uuid FOR NO KEY UPDATE`;
 }
 private async event(id: string, userId: string, db: Prisma.TransactionClient = this.prisma) {
   const row = await db.event.findFirst({ where: { id, OR: [{ sourceScope: 'public' }, { sourceScope: `user:${userId}` }] } });
   if (!row) throw new NotFoundException('Event not found'); return row;
 }
}

@Controller() @UseGuards(AuthGuard) export class PreferencesController {
 constructor(private readonly prisma:PrismaService){}
 @Get('notification-preferences') async get(@CurrentUser()u:RequestUser){const r=await this.prisma.notificationPreference.upsert({where:{userId:u.id},create:{userId:u.id},update:{}});return notificationPreferencesSchema.parse(r);}
 @Patch('notification-preferences') async patch(@CurrentUser()u:RequestUser,@Body(new ZodPipe(updateNotificationPreferencesSchema))b:z.infer<typeof updateNotificationPreferencesSchema>){return notificationPreferencesSchema.parse(await this.prisma.notificationPreference.upsert({where:{userId:u.id},create:{userId:u.id,...b},update:b}));}
 @Get('reminders') async reminders(@CurrentUser()u:RequestUser){return(await this.prisma.reminder.findMany({where:{userId:u.id,enabled:true},orderBy:{fireAt:'asc'}})).map(r=>reminderSchema.parse({...r,fireAt:toIso(r.fireAt)}));}
}
