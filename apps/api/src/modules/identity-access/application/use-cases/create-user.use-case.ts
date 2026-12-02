import {
  DuplicateResourceException,
  IBusinessAuditLogRepository,
  IClockPort,
  IIdGenerator,
  IPasswordHasher,
  ISecurityEventLogRepository,
  IUnitOfWork,
  IUserCredentialRepository,
  IUserRepository,
} from '../../../../application/ports';
import { PermissionDeniedException } from '../../../access-management/domain';
import { EmailAddress, User, USER_STATUS } from '../../domain';
import {
  CreatableUserStatus,
  CreateUserCommand,
  UserDetailResult,
} from '../dtos/user-management.dtos';
import { InvalidUserInputException } from '../exceptions/user-management.application.exceptions';

const MAX_USER_NAME_LENGTH = 255;
const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 128;
const ALLOWED_INITIAL_STATUSES: ReadonlySet<CreatableUserStatus> = new Set([
  USER_STATUS.ACTIVE,
  USER_STATUS.PENDING_VERIFICATION,
]);

function validateInitialPassword(password: string): void {
  if (
    typeof password !== 'string' ||
    password.length < MIN_PASSWORD_LENGTH ||
    password.length > MAX_PASSWORD_LENGTH
  ) {
    throw new InvalidUserInputException(
      `Initial password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters.`,
    );
  }

  const hasUppercase = /[A-Z]/.test(password);
  const hasLowercase = /[a-z]/.test(password);
  const hasDigit = /[0-9]/.test(password);
  const hasSymbol = /[^A-Za-z0-9]/.test(password);

  if (!hasUppercase || !hasLowercase || !hasDigit || !hasSymbol) {
    throw new InvalidUserInputException(
      'Initial password must contain at least one uppercase letter, one lowercase letter, one digit, and one symbol.',
    );
  }
}

/**
 * Creates a new internal user account with an admin-supplied initial password (OQ-3C4-01..03).
 * - Hashes password with Argon2id outside the DB transaction to avoid holding locks/connections.
 * - Persists User, passwordHash, business audit log, and security event atomically in one transaction.
 * - Never assigns roles (handled separately by AssignUserRolesUseCase) and never logs or returns credentials.
 */
export class CreateUserUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly userRepo: IUserRepository,
    private readonly userCredentialRepo: IUserCredentialRepository,
    private readonly passwordHasher: IPasswordHasher,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly securityEventLogger: ISecurityEventLogRepository,
    private readonly idGenerator: IIdGenerator,
    private readonly clock: IClockPort,
  ) {}

  public async execute(command: CreateUserCommand): Promise<UserDetailResult> {
    if (!command.actor.effectivePermissions.includes('users.manage')) {
      throw new PermissionDeniedException('users.manage');
    }

    const name = command.name.trim();
    if (!name || name.length > MAX_USER_NAME_LENGTH) {
      throw new InvalidUserInputException(
        `User name must be between 1 and ${MAX_USER_NAME_LENGTH} characters.`,
      );
    }

    const normalizedEmail = EmailAddress.create(command.email);

    // Do NOT trim or mutate initialPassword (NIST SP 800-63B)
    validateInitialPassword(command.initialPassword);

    const initialStatus: CreatableUserStatus =
      command.status ?? USER_STATUS.ACTIVE;
    if (!ALLOWED_INITIAL_STATUSES.has(initialStatus)) {
      throw new InvalidUserInputException(
        `Invalid initial status "${String(command.status)}". Allowed values: ACTIVE, PENDING_VERIFICATION.`,
      );
    }

    // Compute Argon2id hash OUTSIDE database transaction
    const passwordHash = await this.passwordHasher.hash(
      command.initialPassword,
    );

    return this.unitOfWork.execute(async (tx) => {
      const existing = await this.userRepo.findByEmail(
        normalizedEmail.getValue(),
        tx,
      );
      if (existing) {
        throw new DuplicateResourceException(
          'DUPLICATE_USER_EMAIL',
          `User with email "${normalizedEmail.getValue()}" already exists.`,
        );
      }

      const now = this.clock.now();
      const user = new User({
        id: this.idGenerator.generateUuid(),
        email: normalizedEmail,
        name,
        status: initialStatus,
        emailVerifiedAt: initialStatus === USER_STATUS.ACTIVE ? now : null,
        passwordChangedAt: now,
        lastLoginAt: null,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      });

      await this.userRepo.save(user, tx);
      await this.userCredentialRepo.setPasswordHash(
        user.id,
        passwordHash,
        now,
        tx,
      );

      await this.businessAuditLogger.append(
        {
          actorId: command.actor.userId,
          action: 'USER_CREATED',
          resourceType: 'User',
          resourceId: user.id,
          payloadAfter: {
            email: user.email.getValue(),
            name: user.name,
            status: user.status,
            emailVerifiedAt: user.emailVerifiedAt,
          },
          ipAddress: command.ipAddress ?? null,
          userAgent: command.userAgent ?? null,
        },
        tx,
      );

      await this.securityEventLogger.append(
        {
          userId: user.id,
          eventType: 'USER_ACCOUNT_CREATED',
          severity: 'INFO',
          ipAddress: command.ipAddress ?? null,
          userAgent: command.userAgent ?? null,
          metadata: {
            createdBy: command.actor.userId,
            status: user.status,
          },
        },
        tx,
      );

      return {
        id: user.id,
        email: user.email.getValue(),
        name: user.name,
        status: user.status,
        emailVerifiedAt: user.emailVerifiedAt,
        passwordChangedAt: user.passwordChangedAt,
        lastLoginAt: user.lastLoginAt,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
        activeRoleSlugs: [],
      };
    });
  }
}
