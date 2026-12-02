import {
  IClockPort,
  IIdGenerator,
  InvalidCredentialsException,
  IPasswordHasher,
  ISecurityEventLogRepository,
  ITokenService,
  IUnitOfWork,
  IUserCredentialRepository,
  IUserRepository,
  IUserSessionRepository,
} from '../../../../application/ports';
import { DomainException } from '../../../../common/domain';
import { EmailAddress, User, UserSession } from '../../domain';
import { LoginCommand, LoginResult } from '../dtos/auth-session.dtos';

/**
 * Pre-computed, valid Argon2id PHC hash matching Argon2PasswordHasher OWASP parameters
 * (v=19, m=65536, t=3, p=1) generated once from a synthetic non-account placeholder.
 * Executed on unknown-email / missing-passwordHash login attempts to mitigate timing-based
 * account enumeration without per-request hash generation or .env secrets.
 */
export const DUMMY_ARGON2ID_PASSWORD_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$FLJG8Ol5/aQ9KG7yWFIQeg$JNp+QpSZyoFu4+oSWmS7pJtRqQIkalbD5La4QvZNB0A';

class LockedUserUnavailableError extends Error {
  constructor(public readonly reasonCode: string) {
    super(reasonCode);
    this.name = 'LockedUserUnavailableError';
  }
}

/**
 * Authenticates an internal staff user with email & password, revalidates user status
 * under an exclusive FOR UPDATE row lock inside IUnitOfWork, creates a persistent
 * PostgreSQL session (14-day sliding / 30-day absolute) with SHA-256 refresh token hash,
 * updates lastLoginAt, records security events, and issues an RS256 15-minute access token.
 *
 * Returns generic InvalidCredentialsException on unknown email, wrong password, or
 * non-authenticable account status to prevent account enumeration.
 */
export class LoginUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly userCredentialRepo: IUserCredentialRepository,
    private readonly userRepo: IUserRepository,
    private readonly userSessionRepo: IUserSessionRepository,
    private readonly passwordHasher: IPasswordHasher,
    private readonly tokenService: ITokenService,
    private readonly securityEventLogger: ISecurityEventLogRepository,
    private readonly idGenerator: IIdGenerator,
    private readonly clock: IClockPort,
  ) {}

  public async execute(command: LoginCommand): Promise<LoginResult> {
    if (
      typeof command.password !== 'string' ||
      command.password.length === 0
    ) {
      throw new InvalidCredentialsException();
    }

    let normalizedEmail: string;
    try {
      normalizedEmail = EmailAddress.create(command.email).getValue();
    } catch {
      throw new InvalidCredentialsException();
    }

    const credential =
      await this.userCredentialRepo.findCredentialsByEmail(normalizedEmail);

    if (!credential || !credential.passwordHash) {
      try {
        await this.passwordHasher.verify(
          command.password,
          DUMMY_ARGON2ID_PASSWORD_HASH,
        );
      } catch {
        // Fail-safe: swallow any dummy verification error and always reject generically
      }

      await this.securityEventLogger.append({
        userId: credential?.user.id ?? null,
        eventType: 'AUTH_LOGIN_FAILED',
        severity: 'WARN',
        ipAddress: command.ipAddress ?? null,
        userAgent: command.userAgent ?? null,
        metadata: { reason: 'CREDENTIAL_NOT_AVAILABLE' },
      });
      throw new InvalidCredentialsException();
    }

    const isPasswordValid = await this.passwordHasher.verify(
      command.password,
      credential.passwordHash,
    );

    if (!isPasswordValid) {
      await this.securityEventLogger.append({
        userId: credential.user.id,
        eventType: 'AUTH_LOGIN_FAILED',
        severity: 'WARN',
        ipAddress: command.ipAddress ?? null,
        userAgent: command.userAgent ?? null,
        metadata: { reason: 'INVALID_PASSWORD' },
      });
      throw new InvalidCredentialsException();
    }

    const now = this.clock.now();
    const sessionId = this.idGenerator.generateUuid();
    const tokenFamilyId = this.idGenerator.generateUuid();
    const { rawToken: rawRefreshToken, tokenHash } =
      await this.tokenService.generateRefreshToken();

    const session = UserSession.createInitial({
      id: sessionId,
      userId: credential.user.id,
      tokenFamilyId,
      refreshTokenHash: tokenHash,
      ipAddress: command.ipAddress ?? null,
      userAgent: command.userAgent ?? null,
      now,
    });

    let authenticatedUser: User;
    try {
      authenticatedUser = await this.unitOfWork.execute(async (tx) => {
        const lockedUser = await this.userRepo.findByIdForUpdate(
          credential.user.id,
          tx,
        );
        if (!lockedUser) {
          throw new LockedUserUnavailableError('USER_NOT_FOUND');
        }

        try {
          lockedUser.ensureCanAuthenticate();
        } catch (error) {
          const reasonCode =
            error instanceof DomainException
              ? error.code
              : 'ACCOUNT_CANNOT_AUTHENTICATE';
          throw new LockedUserUnavailableError(reasonCode);
        }

        await this.userSessionRepo.create(session, tx);
        await this.userRepo.updateLastLogin(lockedUser.id, now, tx);
        await this.securityEventLogger.append(
          {
            userId: lockedUser.id,
            eventType: 'AUTH_LOGIN_SUCCESS',
            severity: 'INFO',
            ipAddress: command.ipAddress ?? null,
            userAgent: command.userAgent ?? null,
            metadata: { sessionId, tokenFamilyId },
          },
          tx,
        );

        return lockedUser;
      });
    } catch (error) {
      if (error instanceof LockedUserUnavailableError) {
        await this.securityEventLogger.append({
          userId:
            error.reasonCode === 'USER_NOT_FOUND'
              ? null
              : credential.user.id,
          eventType: 'AUTH_LOGIN_FAILED',
          severity: 'WARN',
          ipAddress: command.ipAddress ?? null,
          userAgent: command.userAgent ?? null,
          metadata: { reason: error.reasonCode },
        });
        throw new InvalidCredentialsException();
      }
      throw error;
    }

    const accessTokenResult = await this.tokenService.generateAccessToken({
      sub: authenticatedUser.id,
      sid: sessionId,
      token_use: 'access',
    });

    return {
      accessToken: accessTokenResult.token,
      accessTokenExpiresAt: accessTokenResult.expiresAt,
      refreshToken: rawRefreshToken,
      sessionId,
      user: {
        id: authenticatedUser.id,
        email: authenticatedUser.email.getValue(),
        name: authenticatedUser.name,
        status: authenticatedUser.status,
        lastLoginAt: now,
      },
    };
  }
}
