import { User } from '../../../modules/identity-access/domain';
import { ITransactionContext } from '../common';

/**
 * Narrow additive credential projection for authentication only (AUTH-01 Option A).
 * Keeps passwordHash isolated from frozen Domain User and frozen IUserRepository.
 */
export interface UserCredentialRecord {
  readonly user: User;
  readonly passwordHash: string | null;
}

export interface IUserCredentialRepository {
  findCredentialsByEmail(
    normalizedEmail: string,
    tx?: ITransactionContext,
  ): Promise<UserCredentialRecord | null>;

  /**
   * Atomically persists a hashed password and passwordChangedAt timestamp for a user
   * within an active database transaction (OQ-3C4-04 approved additive extension).
   */
  setPasswordHash(
    userId: string,
    passwordHash: string,
    passwordChangedAt: Date,
    tx: ITransactionContext,
  ): Promise<void>;
}
