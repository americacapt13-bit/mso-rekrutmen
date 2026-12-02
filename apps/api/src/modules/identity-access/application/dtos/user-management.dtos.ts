import { ActorContext } from '../../../../application/ports';
import { UserStatus } from '../../domain';

export interface UserSummaryDto {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly status: UserStatus;
  readonly emailVerifiedAt: Date | null;
  readonly passwordChangedAt: Date | null;
  readonly lastLoginAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface UserDetailResult extends UserSummaryDto {
  readonly activeRoleSlugs: readonly string[];
}

export interface UserStatusChangeResult {
  readonly userId: string;
  readonly status: UserStatus;
  readonly revokedSessionsCount: number;
  readonly updatedAt: Date;
}

export interface ListUsersQuery {
  readonly actor: ActorContext;
  readonly status?: UserStatus;
  readonly search?: string;
  readonly page?: number;
  readonly limit?: number;
}

export interface GetUserDetailQuery {
  readonly actor: ActorContext;
  readonly targetUserId: string;
}

export type CreatableUserStatus = 'ACTIVE' | 'PENDING_VERIFICATION';

export interface CreateUserCommand {
  readonly actor: ActorContext;
  readonly name: string;
  readonly email: string;
  readonly initialPassword: string;
  readonly status?: CreatableUserStatus;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface UpdateUserCommand {
  readonly actor: ActorContext;
  readonly targetUserId: string;
  readonly name?: string;
  readonly email?: string;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface ActivateUserCommand {
  readonly actor: ActorContext;
  readonly targetUserId: string;
  readonly reason?: string | null;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface SuspendUserCommand {
  readonly actor: ActorContext;
  readonly targetUserId: string;
  readonly reason: string;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface DeactivateUserCommand {
  readonly actor: ActorContext;
  readonly targetUserId: string;
  readonly reason?: string | null;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}
