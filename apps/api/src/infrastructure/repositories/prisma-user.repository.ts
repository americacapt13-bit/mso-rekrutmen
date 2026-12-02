import { Inject, Injectable } from '@nestjs/common';
import { Prisma, User as PrismaUserRecord } from '@prisma/client';
import {
  DuplicateResourceException,
  ITransactionContext,
  IUserRepository,
  PaginatedResult,
  UserFilterParams,
} from '../../application/ports';
import {
  EmailAddress,
  User,
  UserStatus,
} from '../../modules/identity-access/domain';
import {
  mapPrismaDatabaseError,
  PrismaService,
  resolvePrismaClient,
} from '../database';

interface RawUserRow {
  readonly id: string;
  readonly email: string;
  readonly username: string | null;
  readonly name: string;
  readonly passwordHash: string | null;
  readonly status: string;
  readonly emailVerifiedAt: Date | null;
  readonly passwordChangedAt: Date | null;
  readonly lastLoginAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly deletedAt: Date | null;
}

function isUserEmailUniqueViolation(
  error: Prisma.PrismaClientKnownRequestError,
): boolean {
  if (error.code !== 'P2002') {
    return false;
  }
  const target = (error.meta as Record<string, unknown> | undefined)?.target;
  if (Array.isArray(target)) {
    return (
      target.length === 1 &&
      typeof target[0] === 'string' &&
      target[0] === 'email'
    );
  }
  if (typeof target === 'string') {
    return target.includes('users_email_key') || target === 'email';
  }
  return false;
}

@Injectable()
export class PrismaUserRepository implements IUserRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  public async findById(
    id: string,
    tx?: ITransactionContext,
  ): Promise<User | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const record = await client.user.findUnique({ where: { id } });
      return record ? this.toDomain(record) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByIdForUpdate(
    id: string,
    tx: ITransactionContext,
  ): Promise<User | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const rows = await client.$queryRaw<RawUserRow[]>(
        Prisma.sql`
          SELECT
            id,
            email,
            username,
            name,
            password_hash AS "passwordHash",
            status::text AS "status",
            email_verified_at AS "emailVerifiedAt",
            password_changed_at AS "passwordChangedAt",
            last_login_at AS "lastLoginAt",
            created_at AS "createdAt",
            updated_at AS "updatedAt",
            deleted_at AS "deletedAt"
          FROM users
          WHERE id = ${id}::uuid
          FOR UPDATE
        `,
      );
      const row = rows[0];
      return row ? this.toDomain(row) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByEmail(
    normalizedEmail: string,
    tx?: ITransactionContext,
  ): Promise<User | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    const email = normalizedEmail.trim().toLowerCase();
    try {
      const record = await client.user.findUnique({ where: { email } });
      return record ? this.toDomain(record) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByUsername(
    username: string,
    tx?: ITransactionContext,
  ): Promise<User | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const record = await client.user.findUnique({
        where: { username: username.trim() },
      });
      return record ? this.toDomain(record) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async save(user: User, tx?: ITransactionContext): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      await client.user.upsert({
        where: { id: user.id },
        create: {
          id: user.id,
          email: user.email.getValue(),
          name: user.name,
          status: user.status,
          emailVerifiedAt: user.emailVerifiedAt,
          passwordChangedAt: user.passwordChangedAt,
          lastLoginAt: user.lastLoginAt,
          createdAt: user.createdAt,
          updatedAt: user.updatedAt,
          deletedAt: user.deletedAt,
        },
        update: {
          email: user.email.getValue(),
          name: user.name,
          status: user.status,
          emailVerifiedAt: user.emailVerifiedAt,
          passwordChangedAt: user.passwordChangedAt,
          lastLoginAt: user.lastLoginAt,
          updatedAt: user.updatedAt,
          deletedAt: user.deletedAt,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        isUserEmailUniqueViolation(error)
      ) {
        throw new DuplicateResourceException(
          'DUPLICATE_USER_EMAIL',
          `User with email "${user.email.getValue()}" already exists.`,
        );
      }
      throw mapPrismaDatabaseError(error);
    }
  }

  public async updateLastLogin(
    userId: string,
    loginAt: Date,
    tx?: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      await client.user.update({
        where: { id: userId },
        data: { lastLoginAt: loginAt },
      });
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findPaginated(
    params: UserFilterParams,
  ): Promise<PaginatedResult<User>> {
    const search = params.search?.trim();
    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      ...(params.status ? { status: params.status as UserStatus } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { email: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    try {
      const [records, totalCount] = await Promise.all([
        this.prisma.user.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: params.skip,
          take: params.take,
        }),
        this.prisma.user.count({ where }),
      ]);

      return {
        items: records.map((r) => this.toDomain(r)),
        totalCount,
      };
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  private toDomain(record: PrismaUserRecord | RawUserRow): User {
    return new User({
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
  }
}
