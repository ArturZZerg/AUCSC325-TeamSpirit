import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { classScheduleLimit, goalLimit, manualAcademicItemLimit, manualAcademicSource, personalTaskLimit, userExerciseLimit, userFoodLimit } from '@campusflow/contracts';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma.service';
const databaseSuite = process.env.DATABASE_URL ? describe : describe.skip;

// Issues #241 and #242: per-account caps hold, including under concurrent creates at the boundary.
databaseSuite('Per-account record limits', () => {
  let app: INestApplication, db: PrismaService;
  const marker = `limits-${randomUUID()}`, client = () => request(app.getHttpServer());
  const account = async () => {
    const response = await client().post('/auth/register').send({ email: `${marker}-${randomUUID()}@example.test`, displayName: 'Limits',
      password: 'account-limits-test-123', timeZone: 'America/Edmonton' }).expect(201);
    return { userId: response.body.user.id as string, token: `Bearer ${response.body.accessToken}` };
  };
  /** Fires `parallel` identical creates when one slot is left; exactly one may succeed. */
  const race = async (token: string, path: string, body: () => object, parallel = 4) => {
    const responses = await Promise.all(Array.from({ length: parallel }, () => client().post(path).set('Authorization', token).send(body())));
    return responses.map(response => response.status).sort();
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication(); app.useLogger(false); await app.init(); db = app.get(PrismaService);
  });
  afterAll(async () => { if (db) await db.user.deleteMany({ where: { email: { startsWith: marker } } }); if (app) await app.close(); });

  it('keeps custom foods at the cap under concurrent creates', async () => {
    const { userId, token } = await account();
    const food = { per100: { kcal: 60, protein: 10, fat: 1, carbs: 3, fiber: 0 }, portions: [{ label: '1 bottle', grams: 330 }] };
    await db.userFood.createMany({ data: Array.from({ length: userFoodLimit - 1 }, (_, index) => ({ userId, name: `Food ${index}`, ...food })) });
    expect(await race(token, '/nutrition/foods', () => ({ name: 'Shake', ...food }))).toEqual([201, 400, 400, 400]);
    expect(await db.userFood.count({ where: { userId } })).toBe(userFoodLimit);
  });

  it('keeps gym exercises at the cap under concurrent creates', async () => {
    const { userId, token } = await account();
    const exercise = { equipment: 'other', load: 'external', muscles: ['forearms'], note: null, mediaId: null };
    await db.userExercise.createMany({ data: Array.from({ length: userExerciseLimit - 1 }, (_, index) => ({ userId, name: `Move ${index}`, ...exercise })) });
    expect(await race(token, '/gym/exercises', () => ({ name: 'Wrist roller', ...exercise }))).toEqual([201, 400, 400, 400]);
    expect(await db.userExercise.count({ where: { userId } })).toBe(userExerciseLimit);
  });

  it('caps goals and classes', async () => {
    const { userId, token } = await account();
    const goal = { title: 'Stretch', schedule: { kind: 'daily' }, timeZone: 'America/Edmonton' };
    await db.goal.createMany({ data: Array.from({ length: goalLimit - 1 }, () => ({ userId, ...goal })) });
    expect(await race(token, '/goals', () => goal)).toEqual([201, 400, 400, 400]);
    expect(await db.goal.count({ where: { userId } })).toBe(goalLimit);

    const lesson = { title: 'Biology', weekdays: [1, 3], termStart: '2025-03-01', termEnd: '2025-04-30', startTime: '09:00', endTime: '10:00',
      timeZone: 'America/Edmonton', location: null, instructor: null, notes: null, color: 'blue' };
    await db.classSchedule.createMany({ data: Array.from({ length: classScheduleLimit - 1 }, () => ({ userId, ...lesson })) });
    expect(await race(token, '/classes', () => lesson)).toEqual([201, 400, 400, 400]);
    expect(await db.classSchedule.count({ where: { userId } })).toBe(classScheduleLimit);
  });

  it('caps manual coursework without counting Canvas items', async () => {
    const { userId, token } = await account();
    await db.academicItem.createMany({ data: Array.from({ length: manualAcademicItemLimit - 1 }, () => ({ userId, source: manualAcademicSource,
      externalId: randomUUID(), title: 'Essay', kind: 'assignment', submissionState: 'unsubmitted' })) });
    await db.academicItem.create({ data: { userId, source: 'canvas', externalId: randomUUID(), title: 'Canvas quiz', kind: 'quiz', submissionState: 'unsubmitted' } });
    expect(await race(token, '/academic-items', () => ({ title: 'Lab report', kind: 'assignment', due: null }))).toEqual([201, 400, 400, 400]);
    expect(await db.academicItem.count({ where: { userId, source: manualAcademicSource } })).toBe(manualAcademicItemLimit);
  });

  it('caps tasks but still replays a retried create', async () => {
    const { userId, token } = await account();
    await db.personalTask.createMany({ data: Array.from({ length: personalTaskLimit - 1 }, (_, index) => ({ userId, title: `Task ${index}` })) });
    const retry = { title: 'Last one', requestKey: randomUUID() };
    const first = await client().post('/tasks').set('Authorization', token).send(retry).expect(201);
    expect((await client().post('/tasks').set('Authorization', token).send(retry).expect(201)).body.id).toBe(first.body.id);
    const blocked = await client().post('/tasks').set('Authorization', token).send({ title: 'One too many' }).expect(400);
    expect(blocked.body.message).toContain(`${personalTaskLimit} tasks`);
    expect(await db.personalTask.count({ where: { userId } })).toBe(personalTaskLimit);
  });
});
