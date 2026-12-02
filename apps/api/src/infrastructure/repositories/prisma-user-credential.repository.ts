import { Inject, Injectable } from '@nestjs/common';
import {
  ITransactionContext,
  IUserCredentialRepository,
  UserCredentialRecord,
} from '../../application/ports';
import {
  EmailAddress,
  User,
  UserStatus,
} from '../../modules/identity-access/domain';
import {
  InvalidTransactionContextException,
  mapPrismaDatabaseError,
  PrismaService,
  resolvePrismaClient,
} from '../database';

/**
 * Prisma adapter for additive IUserCredentialRepository (AUTH-01 Option A).
 * Reads passwordHash strictly for credential verification in LoginUseCase.
 */
@Injectable()
export class PrismaUserCredentialRepository
  implements IUserCredentialRepository
{
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  public async findCredentialsByEmail(
    normalizedEmail: string,
    tx?: ITransactionContext,
  ): Promise<UserCredentialRecord | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    const email = normalizedEmail.trim().toLowerCase();
    try {
      const record = await client.user.findUnique({ where: { email } });
      if (!record) {
        return null;
      }
      const user = new User({
        id: record.id,
        email: EmailAddress.create(record.email),
        name: record.name,
        status: record.status as UserStatus,
        emailVerifiedAt: record.emailVerifiedAt,
        passwordChangedAt: record.passwordChangedAt,
        lastLoginAt: record.lastLoginAt,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        deletedAt: record.deletedAt,
      });
      return {
        user,
        passwordHash: record.passwordHash,
      };
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async setPasswordHash(
    userId: string,
    passwordHash: string,
    passwordChangedAt: Date,
    tx: ITransactionContext,
  ): Promise<void> {
    if (!tx) {
      throw new InvalidTransactionContextException(
        'setPasswordHash requires an active ITransactionContext.',
      );
    }
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      await client.user.update({
        where: { id: userId },
        data: {
          passwordHash,
          passwordChangedAt,
        },
      });
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }
}
