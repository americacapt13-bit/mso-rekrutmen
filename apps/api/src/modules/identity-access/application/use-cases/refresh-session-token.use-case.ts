import {
  IClockPort,
  IIdGenerator,
  InvalidCredentialsException,
  ISecurityEventLogRepository,
  ITokenService,
  IUnitOfWork,
  IUserRepository,
  IUserSessionRepository,
  TokenReuseDetectedException,
} from '../../../../application/ports';
import { SessionRevokedException } from '../../domain';
import {
  RefreshSessionTokenCommand,
  RefreshSessionTokenResult,
} from '../dtos/auth-session.dtos';

type RefreshTransactionOutcome =
  | {
      readonly kind: 'ROTATED_OK';
      readonly userId: string;
      readonly sessionId: string;
      readonly newRawRefreshToken: string;
    }
  | { readonly kind: 'REUSE_DETECTED' }
  | { readonly kind: 'COMPROMISED_REPLAY' };

/**
 * Atomically rotates a refresh token under a PostgreSQL FOR UPDATE row lock
 * (findByTokenHashForUpdate) inside IUnitOfWork.
 *
 * Enforces approved F-03 per-reason revocation matrix:
 * - ROTATED: revokes entire token family (REUSE_DETECTED), logs CRITICAL security event,
 *   COMMITS via sentinel return, then throws TokenReuseDetectedException.
 * - REUSE_DETECTED: defensive idempotent replay handling — logs WARN event, COMMITS,
 *   no repeated family revocation or CRITICAL alert, then throws TokenReuseDetectedException.
 * - USER_LOGOUT / PASSWORD_CHANGED / ADMIN_REVOCATION: throws SessionRevokedException
 *   without family revocation or CRITICAL alert, preserving original revokeReason.
 */
export class RefreshSessionTokenUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly userSessionRepo: IUserSessionRepository,
    private readonly userRepo: IUserRepository,
    private readonly tokenService: ITokenService,
    private readonly securityEventLogger: ISecurityEventLogRepository,
    private readonly idGenerator: IIdGenerator,
    private readonly clock: IClockPort,
  ) {}

  public async execute(
    command: RefreshSessionTokenCommand,
  ): Promise<RefreshSessionTokenResult> {
    if (
      typeof command.rawRefreshToken !== 'string' ||
      command.rawRefreshToken.trim().length === 0
    ) {
      throw new InvalidCredentialsException('Invalid refresh token.');
    }

    const tokenHash = this.tokenService.hashToken(command.rawRefreshToken);

    const outcome: RefreshTransactionOutcome = await this.unitOfWork.execute(
      async (tx) => {
        const session = await this.userSessionRepo.findByTokenHashForUpdate(
          tokenHash,
          tx,
        );
        if (!session) {
          throw new InvalidCredentialsException('Invalid refresh token.');
        }

        if (session.isRevoked()) {
          if (session.revokeReason === 'ROTATED') {
            const revokedCount = await this.userSessionRepo.revokeTokenFamily(
              session.tokenFamilyId,
              'REUSE_DETECTED',
              tx,
            );
            await this.securityEventLogger.append(
              {
                userId: session.userId,
                eventType: 'TOKEN_REUSE_DETECTED',
                severity: 'CRITICAL',
                ipAddress: command.ipAddress ?? null,
                userAgent: command.userAgent ?? null,
                metadata: {
                  tokenFamilyId: session.tokenFamilyId,
                  replayedSessionId: session.id,
                  revokedCount,
                },
              },
              tx,
            );
            // Sentinel return guarantees family revocation + CRITICAL event COMMIT before throwing
            return { kind: 'REUSE_DETECTED' };
          }

          if (session.revokeReason === 'REUSE_DETECTED') {
            await this.securityEventLogger.append(
              {
                userId: session.userId,
                eventType: 'COMPROMISED_FAMILY_REPLAY',
                severity: 'WARN',
                ipAddress: command.ipAddress ?? null,
                userAgent: command.userAgent ?? null,
                metadata: {
                  tokenFamilyId: session.tokenFamilyId,
                  replayedSessionId: session.id,
                },
              },
              tx,
            );
            return { kind: 'COMPROMISED_REPLAY' };
          }

          // USER_LOGOUT, PASSWORD_CHANGED, ADMIN_REVOCATION -> normal SessionRevokedException
          throw new SessionRevokedException(session.revokeReason ?? undefined);
        }

        const now = this.clock.now();
        session.ensureValid(now);

        const user = await this.userRepo.findById(session.userId, tx);
        if (!user) {
          throw new InvalidCredentialsException('Invalid refresh token.');
        }
        user.ensureCanAuthenticate();

        const newSessionId = this.idGenerator.generateUuid();
        const { rawToken: newRawRefreshToken, tokenHash: newTokenHash } =
          await this.tokenService.generateRefreshToken();

        const childSession = session.rotate(
          newSessionId,
          newTokenHash,
          command.userAgent ?? null,
          command.ipAddress ?? null,
          now,
        );

        await this.userSessionRepo.update(session, tx);
        await this.userSessionRepo.create(childSession, tx);
        await this.securityEventLogger.append(
          {
            userId: user.id,
            eventType: 'AUTH_SESSION_ROTATED',
            severity: 'INFO',
            ipAddress: command.ipAddress ?? null,
            userAgent: command.userAgent ?? null,
            metadata: {
              parentSessionId: session.id,
              childSessionId: childSession.id,
              tokenFamilyId: childSession.tokenFamilyId,
            },
          },
          tx,
        );

        return {
          kind: 'ROTATED_OK',
          userId: user.id,
          sessionId: childSession.id,
          newRawRefreshToken,
        };
      },
    );

    if (
      outcome.kind === 'REUSE_DETECTED' ||
      outcome.kind === 'COMPROMISED_REPLAY'
    ) {
      throw new TokenReuseDetectedException();
    }

    const accessTokenResult = await this.tokenService.generateAccessToken({
      sub: outcome.userId,
      sid: outcome.sessionId,
      token_use: 'access',
    });

    return {
      accessToken: accessTokenResult.token,
      accessTokenExpiresAt: accessTokenResult.expiresAt,
      refreshToken: outcome.newRawRefreshToken,
      sessionId: outcome.sessionId,
    };
  }
}
