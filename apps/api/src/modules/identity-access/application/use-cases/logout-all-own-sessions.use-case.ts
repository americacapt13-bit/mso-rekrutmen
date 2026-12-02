import {
  ISecurityEventLogRepository,
  IUnitOfWork,
  IUserSessionRepository,
} from '../../../../application/ports';
import {
  LogoutAllOwnSessionsCommand,
  LogoutAllSessionsResult,
} from '../dtos/identity-access.dtos';

/**
 * Self-logout across all devices belonging strictly to actor.userId.
 */
export class LogoutAllOwnSessionsUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly userSessionRepo: IUserSessionRepository,
    private readonly securityEventLogger: ISecurityEventLogRepository,
  ) {}

  public async execute(
    command: LogoutAllOwnSessionsCommand,
  ): Promise<LogoutAllSessionsResult> {
    const { actor, ipAddress, userAgent } = command;

    return this.unitOfWork.execute(async (tx) => {
      const revokedCount = await this.userSessionRepo.revokeAllUserSessions(
        actor.userId,
        'USER_LOGOUT',
        tx,
      );

      await this.securityEventLogger.append(
        {
          userId: actor.userId,
          eventType: 'AUTH_SESSION_REVOKED_ALL',
          severity: 'INFO',
          ipAddress: ipAddress ?? null,
          userAgent: userAgent ?? null,
          metadata: { revokedCount },
        },
        tx,
      );

      return { revokedCount };
    });
  }
}
