import {
  IClockPort,
  IEmailOutboxRepository,
  IPasswordResetTokenRepository,
  ISecurityEventLogRepository,
  ITokenService,
  IUnitOfWork,
  IUserRepository,
} from '../../../../application/ports';
import { EmailAddress } from '../../domain';
import { RequestPasswordResetCommand } from '../dtos/identity-access.dtos';

/**
 * Generates a one-time 15-minute CSPRNG password reset token, stores its SHA-256 hash,
 * and enqueues reset instructions via transactional outbox.
 * Silently returns when email is not found or user is inactive to prevent user enumeration.
 */
export class RequestPasswordResetUseCase {
  public static readonly RESET_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes

  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly userRepo: IUserRepository,
    private readonly passwordResetTokenRepo: IPasswordResetTokenRepository,
    private readonly emailOutboxRepo: IEmailOutboxRepository,
    private readonly securityEventLogger: ISecurityEventLogRepository,
    private readonly tokenService: ITokenService,
    private readonly clock: IClockPort,
  ) {}

  public async execute(command: RequestPasswordResetCommand): Promise<void> {
    const email = EmailAddress.create(command.emailRaw);
    const user = await this.userRepo.findByEmail(email.getValue());

    // Prevent user enumeration: return silently if user does not exist or is not active
    if (!user || !user.isActive()) {
      return;
    }

    const { rawToken, tokenHash } =
      await this.tokenService.generatePasswordResetToken();
    const now = this.clock.now();
    const expiresAt = new Date(
      now.getTime() + RequestPasswordResetUseCase.RESET_TOKEN_TTL_MS,
    );

    await this.unitOfWork.execute(async (tx) => {
      await this.passwordResetTokenRepo.create(
        {
          userId: user.id,
          tokenHash,
          expiresAt,
        },
        tx,
      );

      await this.emailOutboxRepo.enqueue(
        {
          recipient: user.email.getValue(),
          subject: 'Password Reset Instructions',
          template: 'password-reset',
          payload: {
            name: user.name,
            resetToken: rawToken,
            expiresInMinutes: 15,
          },
        },
        tx,
      );

      await this.securityEventLogger.append(
        {
          userId: user.id,
          eventType: 'AUTH_PASSWORD_RESET_REQUESTED',
          severity: 'INFO',
          ipAddress: command.ipAddress ?? null,
          userAgent: command.userAgent ?? null,
        },
        tx,
      );
    });
  }
}
