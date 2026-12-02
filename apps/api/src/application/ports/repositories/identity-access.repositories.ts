import { User, UserSession } from '../../../modules/identity-access/domain';
import {
  ITransactionContext,
  PaginatedResult,
  PaginationParams,
} from '../common';

export interface UserFilterParams extends PaginationParams {
  readonly status?: string;
  readonly search?: string;
}

export interface IUserRepository {
  findById(id: string, tx?: ITransactionContext): Promise<User | null>;
  findByIdForUpdate(
    id: string,
    tx: ITransactionContext,
  ): Promise<User | null>;
  findByEmail(
    normalizedEmail: string,
    tx?: ITransactionContext,
  ): Promise<User | null>;
  findByUsername(
    username: string,
    tx?: ITransactionContext,
  ): Promise<User | null>;
  save(user: User, tx?: ITransactionContext): Promise<void>;
  updateLastLogin(
    userId: string,
    loginAt: Date,
    tx?: ITransactionContext,
  ): Promise<void>;
  findPaginated(params: UserFilterParams): Promise<PaginatedResult<User>>;
}

export interface IUserSessionRepository {
  create(session: UserSession, tx?: ITransactionContext): Promise<void>;
  findById(
    sessionId: string,
    tx?: ITransactionContext,
  ): Promise<UserSession | null>;
  findByTokenHash(
    refreshTokenHash: string,
    tx?: ITransactionContext,
  ): Promise<UserSession | null>;

  /**
   * Acquires an exclusive row lock (FOR UPDATE) on the session record
   * during token rotation to prevent concurrent refresh race conditions.
   */
  findByTokenHashForUpdate(
    refreshTokenHash: string,
    tx: ITransactionContext,
  ): Promise<UserSession | null>;

  update(session: UserSession, tx?: ITransactionContext): Promise<void>;
  revokeSession(
    sessionId: string,
    reason: string,
    tx?: ITransactionContext,
  ): Promise<void>;

  /**
   * Revokes all active sessions belonging to a token family when token reuse is detected.
   */
  revokeTokenFamily(
    tokenFamilyId: string,
    reason: string,
    tx?: ITransactionContext,
  ): Promise<number>;

  revokeAllUserSessions(
    userId: string,
    reason: string,
    tx?: ITransactionContext,
  ): Promise<number>;
  deleteExpiredSessions(olderThan: Date): Promise<number>;
}

export interface PasswordResetTokenRecord {
  readonly id: string;
  readonly userId: string;
  readonly expiresAt: Date;
  readonly usedAt: Date | null;
}

export interface IPasswordResetTokenRepository {
  create(
    record: {
      userId: string;
      tokenHash: string;
      expiresAt: Date;
    },
    tx?: ITransactionContext,
  ): Promise<void>;

  findByTokenHash(
    tokenHash: string,
    tx?: ITransactionContext,
  ): Promise<PasswordResetTokenRecord | null>;

  markAsUsed(
    id: string,
    usedAt: Date,
    tx?: ITransactionContext,
  ): Promise<void>;
  deleteExpiredTokens(now: Date): Promise<number>;
}
