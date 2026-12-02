import {
  DuplicateResourceException,
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IClockPort,
  IRoleRepository,
  IUnitOfWork,
  IUserRepository,
} from '../../../../application/ports';
import {
  PermissionDeniedException,
  Role,
} from '../../../access-management/domain';
import { EmailAddress } from '../../domain';
import {
  UpdateUserCommand,
  UserDetailResult,
} from '../dtos/user-management.dtos';
import { InvalidUserInputException } from '../exceptions/user-management.application.exceptions';

const MAX_USER_NAME_LENGTH = 255;

/**
 * Updates profile metadata (name and/or email) for an internal user under an exclusive FOR UPDATE lock.
 * - Enforces Super Admin hierarchy protection (non-Super-Admin cannot modify a Super Admin account).
 * - Never modifies credentials, status, or roles.
 * - Treats identical name & email as an idempotent no-op without persistence or duplicate audit logs.
 */
export class UpdateUserUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly userRepo: IUserRepository,
    private readonly roleRepo: IRoleRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly clock: IClockPort,
  ) {}

  public async execute(command: UpdateUserCommand): Promise<UserDetailResult> {
    if (!command.actor.effectivePermissions.includes('users.manage')) {
      throw new PermissionDeniedException('users.manage');
    }

    let normalizedName: string | undefined;
    if (command.name !== undefined) {
      normalizedName = command.name.trim();
      if (!normalizedName || normalizedName.length > MAX_USER_NAME_LENGTH) {
        throw new InvalidUserInputException(
          `User name must be between 1 and ${MAX_USER_NAME_LENGTH} characters.`,
        );
      }
    }

    const normalizedEmail =
      command.email !== undefined
        ? EmailAddress.create(command.email)
        : undefined;

    return this.unitOfWork.execute(async (tx) => {
      const targetUser = await this.userRepo.findByIdForUpdate(
        command.targetUserId,
        tx,
      );
      if (!targetUser || targetUser.isDeleted()) {
        throw new EntityNotFoundException('User', command.targetUserId);
      }

      const activeRoles = await this.roleRepo.findActiveRolesByUserId(
        targetUser.id,
        tx,
      );
      const targetIsSuperAdmin = activeRoles.some(
        (r) => r.slug === Role.SUPER_ADMIN_SLUG,
      );
      const actorIsSuperAdmin = command.actor.activeRoles.includes(
        Role.SUPER_ADMIN_SLUG,
      );

      if (targetIsSuperAdmin && !actorIsSuperAdmin) {
        throw new PermissionDeniedException('super-admin.user_management');
      }

      const nextName = normalizedName ?? targetUser.name;
      const nextEmail = normalizedEmail ?? targetUser.email;

      const nameChanged = nextName !== targetUser.name;
      const emailChanged = !nextEmail.equals(targetUser.email);

      if (emailChanged) {
        const existingByEmail = await this.userRepo.findByEmail(
          nextEmail.getValue(),
          tx,
        );
        if (existingByEmail && existingByEmail.id !== targetUser.id) {
          throw new DuplicateResourceException(
            'DUPLICATE_USER_EMAIL',
            `User with email "${nextEmail.getValue()}" already exists.`,
          );
        }
      }

      if (nameChanged || emailChanged) {
        const previousName = targetUser.name;
        const previousEmail = targetUser.email.getValue();
        const now = this.clock.now();

        if (nameChanged) {
          targetUser.updateName(nextName, now);
        }
        if (emailChanged) {
          targetUser.updateEmail(nextEmail, now);
        }

        await this.userRepo.save(targetUser, tx);

        await this.businessAuditLogger.append(
          {
            actorId: command.actor.userId,
            action: 'USER_UPDATED',
            resourceType: 'User',
            resourceId: targetUser.id,
            payloadBefore: {
              name: previousName,
              email: previousEmail,
            },
            payloadAfter: {
              name: targetUser.name,
              email: targetUser.email.getValue(),
            },
            ipAddress: command.ipAddress ?? null,
            userAgent: command.userAgent ?? null,
          },
          tx,
        );
      }

      const activeRoleSlugs = Array.from(
        new Set(activeRoles.map((r) => r.slug)),
      ).sort();

      return {
        id: targetUser.id,
        email: targetUser.email.getValue(),
        name: targetUser.name,
        status: targetUser.status,
        emailVerifiedAt: targetUser.emailVerifiedAt,
        passwordChangedAt: targetUser.passwordChangedAt,
        lastLoginAt: targetUser.lastLoginAt,
        createdAt: targetUser.createdAt,
        updatedAt: targetUser.updatedAt,
        activeRoleSlugs,
      };
    });
  }
}
