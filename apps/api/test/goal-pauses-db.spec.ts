import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { goalPauseLimit } from '@campusflow/contracts';
import { addCalendarDays, localDateAt } from '@campusflow/domain';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma.service';
const databaseSuite = process.env.DATABASE_URL ? describe : describe.skip;

// Issue #247, ADR 030: resuming a goal records the ended pause in goal-local dates.
databaseSuite('Goal pause intervals', () => {
  let app: INestApplication, db: PrismaService, token: string, otherToken: string;
  const marker = `goal-pauses-${randomUUID()}`, client = () => request(app.getHttpServer());
  const zone = 'America/Edmonton', today = () => localDateAt(new Date().toISOString(), zone);
  const createGoal = async (auth = token) => (await client().post('/goals').set('Authorization', auth)
    .send({ title: 'Stretch', schedule: { kind: 'daily' }, timeZone: zone }).expect(201)).body.id as string;
  const pause = (goalId: string, paused: boolean, auth = token) => client().post(`/goals/${goalId}/pause`).set('Authorization', auth).send({ paused });
  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication(); app.useLogger(false); await app.init(); db = app.get(PrismaService);
    for (const label of ['first', 'second']) {
      const response = await client().post('/auth/register').send({ email: `${marker}-${label}@example.test`, displayName: label,
        password: 'goal-pauses-test-123', timeZone: zone }).expect(201);
      if (label === 'first') token = `Bearer ${response.body.accessToken}`; else otherToken = `Bearer ${response.body.accessToken}`;
    }
  });
  afterAll(async () => { if (db) await db.user.deleteMany({ where: { email: { startsWith: marker } } }); if (app) await app.close(); });

  it('records the pause through yesterday on resume and returns it everywhere goals are read', async () => {
    const goalId = await createGoal();
    await pause(goalId, true).expect(201);
    // Pretend the goal was paused three goal-local days ago (noon avoids DST edges).
    const from = addCalendarDays(today(), -3);
    await db.goal.update({ where: { id: goalId }, data: { pausedAt: new Date(`${from}T19:00:00Z`) } });
    const resumed = await pause(goalId, false).expect(201);
    const expected = [{ from, through: addCalendarDays(today(), -1) }];
    expect(resumed.body).toMatchObject({ pausedAt: null, pauses: expected });
    // A repeated resume is a no-op.
    await pause(goalId, false).expect(201);
    expect(await db.goalPause.count({ where: { goalId } })).toBe(1);
    expect((await client().get('/goals').set('Authorization', token).expect(200)).body.find((goal: { id: string }) => goal.id === goalId).pauses).toEqual(expected);
    expect((await client().get('/snapshot').set('Authorization', token).expect(200)).body.goals.find((goal: { id: string }) => goal.id === goalId).pauses).toEqual(expected);
    expect((await client().get('/me/export').set('Authorization', token).expect(200)).body.goals.find((goal: { id: string }) => goal.id === goalId).pauses).toEqual(expected);
  });

  it('stores nothing for a pause resumed on the same day and keeps accounts apart', async () => {
    const goalId = await createGoal();
    await pause(goalId, true).expect(201);
    expect((await pause(goalId, false).expect(201)).body.pauses).toEqual([]);
    expect(await db.goalPause.count({ where: { goalId } })).toBe(0);
    await pause(goalId, true, otherToken).expect(404);
  });

  it(`keeps only the ${goalPauseLimit} most recent pauses`, async () => {
    const goalId = await createGoal(), userId = (await db.goal.findUniqueOrThrow({ where: { id: goalId } })).userId;
    await db.goalPause.createMany({ data: Array.from({ length: goalPauseLimit }, (_, index) => {
      const date = addCalendarDays('2025-01-01', index * 2);
      return { userId, goalId, fromDate: date, throughDate: date };
    }) });
    await pause(goalId, true).expect(201);
    await db.goal.update({ where: { id: goalId }, data: { pausedAt: new Date(`${addCalendarDays(today(), -2)}T19:00:00Z`) } });
    const pauses = (await pause(goalId, false).expect(201)).body.pauses as { from: string }[];
    expect(pauses).toHaveLength(goalPauseLimit);
    expect(pauses[0].from).toBe('2025-01-03');
    expect(pauses.at(-1)!.from).toBe(addCalendarDays(today(), -2));
  });

  it('removes pauses with their goal', async () => {
    const goalId = await createGoal();
    await pause(goalId, true).expect(201);
    await db.goal.update({ where: { id: goalId }, data: { pausedAt: new Date(`${addCalendarDays(today(), -2)}T19:00:00Z`) } });
    await pause(goalId, false).expect(201);
    await client().delete(`/goals/${goalId}`).set('Authorization', token).expect(200);
    expect(await db.goalPause.count({ where: { goalId } })).toBe(0);
  });
});
