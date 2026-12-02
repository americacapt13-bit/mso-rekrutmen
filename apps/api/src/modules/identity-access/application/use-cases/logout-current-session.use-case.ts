import {
  EntityNotFoundException,
  ISecurityEventLogRepository,
  IUnitOfWork,
  IUserSessionRepository,
} from '../../../../application/ports';
import { LogoutCurrentSessionCommand } from '../dtos/identity-access.dtos';

/**
 * Revokes ONLY the active session matching actor.sessionId from the trusted ActorContext.
 * Never revokes another user's or another device's session.
 */
export class LogoutCurrentSessionUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly userSessionRepo: IUserSessionRepository,
    private readonly securityEventLogger: ISecurityEventLogRepository,
  ) {}

  public async execute(command: LogoutCurrentSessionCommand): Promise<void> {
    const { actor, ipAddress, userAgent } = command;

    await this.unitOfWork.execute(async (tx) => {
      const session = await this.userSessionRepo.findById(actor.sessionId, tx);
      if (!session || session.userId !== actor.userId) {
        throw new EntityNotFoundException('UserSession', actor.sessionId);
      }

      session.revoke('USER_LOGOUT');
      await this.userSessionRepo.revokeSession(
        actor.sessionId,
        'USER_LOGOUT',
        tx,
      );

      await this.securityEventLogger.append(
        {
          userId: actor.userId,
          eventType: 'AUTH_SESSION_REVOKED_CURRENT',
          severity: 'INFO',
          ipAddress: ipAddress ?? null,
          userAgent: userAgent ?? null,
          metadata: { sessionId: actor.sessionId },
        },
        tx,
      );
    });
  }
}
