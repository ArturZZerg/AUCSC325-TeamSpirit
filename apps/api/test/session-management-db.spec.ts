import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma.service';

const databaseSuite = process.env.DATABASE_URL ? describe : describe.skip;
databaseSuite('Account session management with disposable PostgreSQL accounts', () => {
  let app: INestApplication, db: PrismaService;
  const marker = `sessions-${randomUUID()}`, password = 'session-test-password-123';
  const client = () => request(app.getHttpServer());
  const bearer = (token: string) => `Bearer ${token}`;
  const hash = (token: string) => createHash('sha256').update(token).digest('hex');
  const register = async () => {
    const email = `${marker}-${randomUUID()}@example.test`;
    await client().post('/auth/register').send({ email, password, displayName: 'Student', timeZone: 'America/Edmonton' }).expect(201);
    return email;
  };
  const login = async (email: string) => (await client().post('/auth/login').send({ email, password }).expect(201)).body.accessToken as string;
  const list = async (token: string) => (await client().get('/auth/sessions').set('Authorization', bearer(token)).expect(200)).body as { sessions: { id: string; current: boolean }[] };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication(); app.useLogger(false); await app.init();
    db = app.get(PrismaService);
  });
  afterAll(async () => {
    if (db) await db.user.deleteMany({ where: { email: { startsWith: marker } } });
    if (app) await app.close();
  });

  it('lists only the caller\'s active sessions, marks the current one, and is never cached', async () => {
    const email = await register(), first = await login(email), second = await login(email);
    const other = await login(await register());
    const response = await client().get('/auth/sessions').set('Authorization', bearer(second)).expect(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    const sessions = (response.body as { sessions: { id: string; current: boolean }[] }).sessions;
    const owned = await db.session.findMany({ where: { user: { email }, revokedAt: null }, select: { id: true } });
    expect(sessions.map(item => item.id).sort()).toEqual(owned.map(item => item.id).sort());
    expect(sessions.filter(item => item.current)).toHaveLength(1);
    expect(JSON.stringify(response.body)).not.toContain(first);
    expect(JSON.stringify(response.body)).not.toContain(other);
  });

  it('revokes another device without touching the current one', async () => {
    const email = await register(), stale = await login(email), current = await login(email);
    const target = await db.session.findUniqueOrThrow({ where: { tokenHash: hash(stale) }, select: { id: true } });
    await client().delete(`/auth/sessions/${target.id}`).set('Authorization', bearer(current)).expect(200, { revoked: true });
    await client().get('/me').set('Authorization', bearer(stale)).expect(401);
    await client().get('/me').set('Authorization', bearer(current)).expect(200);
    expect((await list(current)).sessions.map(item => item.id)).not.toContain(target.id);
    await client().delete(`/auth/sessions/${target.id}`).set('Authorization', bearer(current)).expect(404);
  });

  it('refuses to revoke a session owned by another account', async () => {
    const victimEmail = await register(), victim = await login(victimEmail), attacker = await login(await register());
    const [victimSession] = (await list(victim)).sessions;
    await client().delete(`/auth/sessions/${victimSession.id}`).set('Authorization', bearer(attacker)).expect(404);
    await client().get('/me').set('Authorization', bearer(victim)).expect(200);
    await client().delete(`/auth/sessions/${randomUUID()}`).set('Authorization', bearer(attacker)).expect(404);
  });

  it('signs out everywhere for the caller only', async () => {
    const email = await register(), a = await login(email), b = await login(email);
    const bystander = await login(await register());
    await client().post('/auth/sessions/revoke-all').set('Authorization', bearer(a)).expect(201, { revoked: true });
    await client().get('/me').set('Authorization', bearer(a)).expect(401);
    await client().get('/me').set('Authorization', bearer(b)).expect(401);
    await client().get('/me').set('Authorization', bearer(bystander)).expect(200);
    expect(await db.session.count({ where: { user: { email }, revokedAt: null } })).toBe(0);
  });

  it('requires authentication for every session route', async () => {
    await client().get('/auth/sessions').expect(401);
    await client().delete(`/auth/sessions/${randomUUID()}`).expect(401);
    await client().post('/auth/sessions/revoke-all').expect(401);
  });
});
