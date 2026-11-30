import { createHash } from 'node:crypto';
import { AuthService } from '../src/auth';

const userId = '10000000-0000-4000-8000-000000000001';
const sessionId = '20000000-0000-4000-8000-000000000001';
const token = 'current-session-token';
const tokenHash = createHash('sha256').update(token).digest('hex');

function service(prisma: unknown) {
  return new AuthService(prisma as never, {} as never, { mode: 'preview' }, {} as never);
}

describe('account session management', () => {
  it('lists active sessions without exposing bearer tokens', async () => {
    const prisma = { session: { findMany: jest.fn().mockResolvedValue([
      { id: sessionId, createdAt: new Date('2026-11-29T10:00:00.000Z'), expiresAt: new Date('2026-12-29T10:00:00.000Z'), tokenHash },
    ]) } };
    const result = await service(prisma).sessions(userId, token);

    expect(result).toEqual({ sessions: [{ id: sessionId, createdAt: '2026-11-29T10:00:00.000Z', expiresAt: '2026-12-29T10:00:00.000Z', current: true }] });
    expect(JSON.stringify(result)).not.toContain(tokenHash);
    expect(prisma.session.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId, revokedAt: null, expiresAt: { gt: expect.any(Date) } }), select: { id: true, createdAt: true, expiresAt: true, tokenHash: true } }));
  });

  it('revokes only a session owned by the current account', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const result = await service({ session: { updateMany } }).revokeSession(userId, sessionId);

    expect(result).toEqual({ revoked: true });
    expect(updateMany).toHaveBeenCalledWith({ where: { id: sessionId, userId, revokedAt: null }, data: { revokedAt: expect.any(Date) } });
  });

  it('revokes every active session for sign out everywhere', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 3 });
    await expect(service({ session: { updateMany } }).revokeAllSessions(userId)).resolves.toEqual({ revoked: true });
    expect(updateMany).toHaveBeenCalledWith({ where: { userId, revokedAt: null }, data: { revokedAt: expect.any(Date) } });
  });

  it('rejects a session that is already inactive', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 0 });
    await expect(service({ session: { updateMany } }).revokeSession(userId, sessionId)).rejects.toMatchObject({ status: 404 });
  });
});
