import { Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header, Inject, Injectable, NotFoundException, Param, Patch, Post, Req, ServiceUnavailableException, UnauthorizedException, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { accountSessionRevokedSchema, accountSessionsSchema, idSchema, loginRequestSchema, registerRequestSchema, timeZoneSchema, userSchema } from '@campusflow/contracts';
import { z } from 'zod';
import { AuthGuard, CurrentToken, CurrentUser, RequestUser, ZodPipe, toIso } from './common';
import { PrismaService } from './prisma.service';
import { DUMMY_PASSWORD_HASH, hashPassword, verifyPassword } from './password';
import { REGISTRATION_CONFIG, type RegistrationConfig } from './auth-config';
import { EmailVerificationService } from './email-verification';
import { AuthRateService } from './auth-rate';
import { requestSource, type SourceRequest } from './request-source';

const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const EMAIL_VERIFICATION_EXPIRY_MINUTES = 15 as const;
const updateMeSchema = z.object({ displayName: z.string().min(1).max(100).optional(), timeZone: timeZoneSchema.optional() }).strict();

@Injectable()
export class AuthService {
  constructor(private readonly prisma: PrismaService, private readonly verification: EmailVerificationService,
    @Inject(REGISTRATION_CONFIG) private readonly registration: RegistrationConfig, private readonly rates: AuthRateService) {}
  capability() { return { registration: this.registration.mode, verificationAvailable: this.verification.available() }; }
  private verificationResponse(codeRequested: boolean) {
    return { verificationRequired: true as const, codeRequested, expiresInMinutes: EMAIL_VERIFICATION_EXPIRY_MINUTES };
  }
  private async issue(tx: Prisma.TransactionClient, user: { id:string; email:string; displayName:string; timeZone:string; createdAt:Date }) { const token = randomBytes(32).toString('base64url'); const expiresAt = new Date(Date.now() + SESSION_MS); await tx.session.create({ data: { userId:user.id, tokenHash:createHash('sha256').update(token).digest('hex'), expiresAt } }); return { accessToken:token, expiresAt:toIso(expiresAt), user:userSchema.parse({id:user.id,email:user.email,displayName:user.displayName,timeZone:user.timeZone,createdAt:toIso(user.createdAt)}) }; }
  async register(input: z.infer<typeof registerRequestSchema>, source = 'unknown') {
    if (this.registration.mode === 'closed') throw new ServiceUnavailableException('New accounts are currently unavailable. Existing users can sign in.');
    const quota = this.registration.mode === 'verified' ? await this.verification.admit(source, input.email) : null;
    if (!quota) await this.rates.admitRegistration(source);
    const passwordHash = await hashPassword(input.password);
    try {
      return await this.prisma.$transaction(async tx => {
        const user = await tx.user.create({ data:{ email:input.email.trim().toLowerCase(), passwordHash, displayName:input.displayName, timeZone:input.timeZone, notificationPreference:{create:{}} } });
        if (quota) {
          if (quota.recipientAllowed) await this.verification.enqueue(tx, user);
          return this.verificationResponse(quota.recipientAllowed);
        }
        return this.issue(tx, user);
      });
    } catch(error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        if (this.registration.mode === 'verified') {
          // Do not disclose that the address is registered. The response must
          // match a new verified signup, but never create a second identity.
          return this.verificationResponse(quota?.recipientAllowed ?? false);
        }
        throw new ConflictException('Email already registered');
      }
      throw error;
    }
  }
  async login(input: z.infer<typeof loginRequestSchema>, source = 'unknown') {
    const email = input.email.trim().toLowerCase();
    await this.rates.admitLogin(source, email);
    const candidate = await this.prisma.user.findUnique({ where: { email }, select: { passwordHash: true } });
    // scrypt runs outside the User lock (#195), against a dummy hash for unknown emails (#231).
    const passwordValid = await verifyPassword(input.password, candidate?.passwordHash ?? DUMMY_PASSWORD_HASH);
    if (!candidate || !passwordValid) {
      this.rates.loginFailed(email);
      throw new UnauthorizedException('Invalid email or password');
    }
    const result = await this.prisma.$transaction(async tx => {
      // Reset/deletion take this same lock before changing credentials or sessions.
      const [user] = await tx.$queryRaw<{ id:string; email:string; displayName:string; timeZone:string; createdAt:Date; passwordHash:string; emailVerifiedAt:Date|null }[]>`
        SELECT "id", "email", "displayName", "timeZone", "createdAt", "passwordHash", "emailVerifiedAt" FROM "User" WHERE "email" = ${email} FOR UPDATE`;
      // The hash checked before the lock must still be current, or a reset raced this login.
      if (!user || user.passwordHash !== candidate.passwordHash) return null;
      if (this.registration.mode !== 'preview' && !user.emailVerifiedAt) {
        return { verificationRequired: true as const };
      }
      return this.issue(tx, user);
    }, { timeout: 5000, maxWait: 5000 });
    if (!result) {
      this.rates.loginFailed(email);
      throw new UnauthorizedException('Invalid email or password');
    }
    this.rates.loginSucceeded(email);
    if ('verificationRequired' in result) {
      // A separate phase avoids nested transactions with small production pools.
      // It rechecks password/ownership under User lock before queuing any mail.
      const codeRequested = await this.verification.requestCode({ email, password: input.password }, source);
      return this.verificationResponse(codeRequested);
    }
    return result;
  }
  async logout(token: string): Promise<void> { await this.prisma.session.updateMany({where:{tokenHash:createHash('sha256').update(token).digest('hex'),revokedAt:null},data:{revokedAt:new Date()}}); }
  async sessions(userId: string, token: string) {
    const now = new Date();
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const rows = await this.prisma.session.findMany({ where: { userId, revokedAt: null, expiresAt: { gt: now } }, orderBy: { createdAt: 'desc' }, select: { id: true, createdAt: true, expiresAt: true, tokenHash: true } });
    return accountSessionsSchema.parse({ sessions: rows.map(row => ({ id: row.id, createdAt: toIso(row.createdAt), expiresAt: toIso(row.expiresAt), current: row.tokenHash === tokenHash })) });
  }
  async revokeSession(userId: string, sessionId: string) {
    const result = await this.prisma.session.updateMany({ where: { id: sessionId, userId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!result.count) throw new NotFoundException('That session is no longer active.');
    return accountSessionRevokedSchema.parse({ revoked: true });
  }
  async revokeAllSessions(userId: string) {
    await this.prisma.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    return accountSessionRevokedSchema.parse({ revoked: true });
  }
  async admitPassword(userId: string, source: string) { await this.rates.admitPassword(userId, source); }
  async confirmCurrentPassword(password: string, encoded: string) {
    if (!await verifyPassword(password, encoded)) throw new ForbiddenException('Current password is incorrect. Your account has been kept.');
  }
}

@Controller('auth') export class AuthController {
  constructor(private readonly auth:AuthService) {}
  @Get('capability') @Header('Cache-Control', 'private, no-store') capability() { return this.auth.capability(); }
  @Post('register') @Header('Cache-Control', 'private, no-store') register(@Body(new ZodPipe(registerRequestSchema)) body:z.infer<typeof registerRequestSchema>, @Req() request: SourceRequest) { return this.auth.register(body, requestSource(request)); }
  @Post('login') @Header('Cache-Control', 'private, no-store') login(@Body(new ZodPipe(loginRequestSchema)) body:z.infer<typeof loginRequestSchema>, @Req() request: SourceRequest) { return this.auth.login(body, requestSource(request)); }
  @Post('logout') @UseGuards(AuthGuard) async logout(@CurrentToken() token:string):Promise<void> { await this.auth.logout(token); }
  @Get('sessions') @UseGuards(AuthGuard) @Header('Cache-Control', 'private, no-store') sessions(@CurrentUser() user:RequestUser, @CurrentToken() token:string) { return this.auth.sessions(user.id, token); }
  @Delete('sessions/:id') @UseGuards(AuthGuard) revokeSession(@CurrentUser() user:RequestUser, @Param('id', new ZodPipe(idSchema)) sessionId:string) { return this.auth.revokeSession(user.id, sessionId); }
  @Post('sessions/revoke-all') @UseGuards(AuthGuard) revokeAllSessions(@CurrentUser() user:RequestUser) { return this.auth.revokeAllSessions(user.id); }
}

@Controller('me') @UseGuards(AuthGuard) export class MeController {
  constructor(private readonly prisma:PrismaService) {}
  @Get() @Header('Cache-Control', 'private, no-store') async get(@CurrentUser() user:RequestUser) { const record=await this.prisma.user.findUniqueOrThrow({where:{id:user.id}}); return userSchema.parse({...record,createdAt:toIso(record.createdAt)}); }
  @Patch() async patch(@CurrentUser() user:RequestUser,@Body(new ZodPipe(updateMeSchema)) body:z.infer<typeof updateMeSchema>) { const record=await this.prisma.user.update({where:{id:user.id},data:body}); return userSchema.parse({...record,createdAt:toIso(record.createdAt)}); }
}
