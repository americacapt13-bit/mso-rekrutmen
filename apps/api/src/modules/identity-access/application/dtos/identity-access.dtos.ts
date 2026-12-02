import { ActorContext, MenuRecord } from '../../../../application/ports';

export interface LogoutCurrentSessionCommand {
  readonly actor: ActorContext;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface LogoutAllOwnSessionsCommand {
  readonly actor: ActorContext;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface AdminRevokeUserSessionsCommand {
  readonly actor: ActorContext;
  readonly targetUserId: string;
  readonly reason: string;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface LogoutAllSessionsResult {
  readonly revokedCount: number;
}

export interface RequestPasswordResetCommand {
  readonly emailRaw: string;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface GetCurrentUserQuery {
  readonly actor: ActorContext;
}

export interface GetCurrentUserResult {
  readonly user: {
    readonly id: string;
    readonly email: string;
    readonly name: string;
    readonly status: string;
    readonly lastLoginAt: Date | null;
  };
  readonly activeRoles: readonly string[];
  readonly effectivePermissions: readonly string[];
  readonly menus: readonly MenuRecord[];
}
