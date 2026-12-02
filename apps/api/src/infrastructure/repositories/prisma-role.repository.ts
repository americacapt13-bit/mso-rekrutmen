import { Inject, Injectable } from '@nestjs/common';
import { Prisma, Role as PrismaRoleRecord } from '@prisma/client';
import {
  DuplicateResourceException,
  IRoleRepository,
  ITransactionContext,
  PaginatedResult,
  RoleFilterParams,
} from '../../application/ports';
import { Role } from '../../modules/access-management/domain';
import {
  mapPrismaDatabaseError,
  PrismaService,
  resolvePrismaClient,
} from '../database';

interface RawRoleRow {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly description: string | null;
  readonly isSystem: boolean;
  readonly isActive: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

function isRoleSlugUniqueViolation(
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
      target[0] === 'slug'
    );
  }
  if (typeof target === 'string') {
    return target.includes('roles_slug_key');
  }
  return false;
}

@Injectable()
export class PrismaRoleRepository implements IRoleRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  public async findById(
    id: string,
    tx?: ITransactionContext,
  ): Promise<Role | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const record = await client.role.findUnique({ where: { id } });
      return record ? this.toDomain(record) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByIdForUpdate(
    id: string,
    tx: ITransactionContext,
  ): Promise<Role | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const rows = await client.$queryRaw<RawRoleRow[]>(
        Prisma.sql`
          SELECT
            id,
            name,
            slug,
            description,
            is_system AS "isSystem",
            is_active AS "isActive",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
          FROM roles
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

  public async findBySlug(
    slug: string,
    tx?: ITransactionContext,
  ): Promise<Role | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    const normSlug = slug.trim().toLowerCase();
    try {
      const record = await client.role.findUnique({
        where: { slug: normSlug },
      });
      return record ? this.toDomain(record) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findBySlugForShare(
    slug: string,
    tx: ITransactionContext,
  ): Promise<Role | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    const normSlug = slug.trim().toLowerCase();
    try {
      const rows = await client.$queryRaw<RawRoleRow[]>(
        Prisma.sql`
          SELECT
            id,
            name,
            slug,
            description,
            is_system AS "isSystem",
            is_active AS "isActive",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
          FROM roles
          WHERE slug = ${normSlug}
          FOR SHARE
        `,
      );
      const row = rows[0];
      return row ? this.toDomain(row) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findBySlugsForShare(
    slugs: readonly string[],
    tx: ITransactionContext,
  ): Promise<Role[]> {
    const client = resolvePrismaClient(this.prisma, tx);
    const normSlugs = Array.from(
      new Set(
        slugs.map((s) => s.trim().toLowerCase()).filter((s) => s.length > 0),
      ),
    );
    if (normSlugs.length === 0) {
      return [];
    }

    try {
      const rows = await client.$queryRaw<RawRoleRow[]>(
        Prisma.sql`
          SELECT
            id,
            name,
            slug,
            description,
            is_system AS "isSystem",
            is_active AS "isActive",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
          FROM roles
          WHERE slug IN (${Prisma.join(normSlugs)})
          ORDER BY id ASC
          FOR SHARE
        `,
      );
      return rows.map((row) => this.toDomain(row));
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findAll(includeInactive = false): Promise<Role[]> {
    try {
      const records = await this.prisma.role.findMany({
        where: includeInactive ? undefined : { isActive: true },
        orderBy: [{ isSystem: 'desc' }, { slug: 'asc' }],
      });
      return records.map((r) => this.toDomain(r));
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findPaginated(
    params: RoleFilterParams,
  ): Promise<PaginatedResult<Role>> {
    const search = params.search?.trim();
    const excludeSlugs = params.excludeSlugs
      ?.map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0);

    const where: Prisma.RoleWhereInput = {
      ...(params.includeInactive ? {} : { isActive: true }),
      ...(params.isSystem !== undefined ? { isSystem: params.isSystem } : {}),
      ...(excludeSlugs && excludeSlugs.length > 0
        ? { slug: { notIn: excludeSlugs } }
        : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { slug: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    try {
      const [records, totalCount] = await Promise.all([
        this.prisma.role.findMany({
          where,
          orderBy: [{ isSystem: 'desc' }, { slug: 'asc' }],
          skip: params.skip,
          take: params.take,
        }),
        this.prisma.role.count({ where }),
      ]);

      return {
        items: records.map((r) => this.toDomain(r)),
        totalCount,
      };
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findActiveRolesByUserId(
    userId: string,
    tx?: ITransactionContext,
  ): Promise<Role[]> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const assignments = await client.userRole.findMany({
        where: {
          userId,
          role: { isActive: true },
        },
        include: { role: true },
        orderBy: { role: { slug: 'asc' } },
      });
      return assignments.map((a) => this.toDomain(a.role));
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findRolesByUserId(
    userId: string,
    tx?: ITransactionContext,
  ): Promise<Role[]> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const assignments = await client.userRole.findMany({
        where: { userId },
        include: { role: true },
        orderBy: { role: { slug: 'asc' } },
      });
      return assignments.map((a) => this.toDomain(a.role));
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async save(role: Role, tx?: ITransactionContext): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      await client.role.upsert({
        where: { id: role.id },
        create: {
          id: role.id,
          name: role.name,
          slug: role.slug,
          description: role.description,
          isSystem: role.isSystem,
          isActive: role.isActive,
          createdAt: role.createdAt,
          updatedAt: role.updatedAt,
        },
        update: {
          name: role.name,
          description: role.description,
          isActive: role.isActive,
          updatedAt: role.updatedAt,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        isRoleSlugUniqueViolation(error)
      ) {
        throw new DuplicateResourceException(
          'DUPLICATE_ROLE_SLUG',
          `Role with slug "${role.slug}" already exists.`,
        );
      }
      throw mapPrismaDatabaseError(error);
    }
  }

  public async syncRolePermissions(
    roleId: string,
    permissionIds: readonly string[],
    tx: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    const uniquePermIds = Array.from(new Set(permissionIds));
    try {
      await client.rolePermission.deleteMany({
        where: { roleId },
      });
      if (uniquePermIds.length > 0) {
        await client.rolePermission.createMany({
          data: uniquePermIds.map((permissionId) => ({
            roleId,
            permissionId,
          })),
          skipDuplicates: true,
        });
      }
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async delete(id: string, tx?: ITransactionContext): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      await client.role.delete({ where: { id } });
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async countUsersByRoleId(
    roleId: string,
    tx?: ITransactionContext,
  ): Promise<number> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      return await client.userRole.count({
        where: { roleId },
      });
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async countActiveUsersByRoleSlug(
    slug: string,
    tx: ITransactionContext,
  ): Promise<number> {
    const client = resolvePrismaClient(this.prisma, tx);
    const normSlug = slug.trim().toLowerCase();
    try {
      return await client.userRole.count({
        where: {
          role: {
            slug: normSlug,
            isActive: true,
          },
          user: {
            status: 'ACTIVE',
            deletedAt: null,
          },
        },
      });
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async assignUserRoles(
    userId: string,
    roleIds: readonly string[],
    tx?: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    const uniqueRoleIds = Array.from(new Set(roleIds));
    try {
      await client.userRole.deleteMany({
        where: { userId },
      });
      if (uniqueRoleIds.length > 0) {
        await client.userRole.createMany({
          data: uniqueRoleIds.map((roleId) => ({
            userId,
            roleId,
          })),
          skipDuplicates: true,
        });
      }
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async revokeUserRole(
    userId: string,
    roleId: string,
    tx: ITransactionContext,
  ): Promise<boolean> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const result = await client.userRole.deleteMany({
        where: {
          userId,
          roleId,
        },
      });
      return result.count > 0;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  private toDomain(record: PrismaRoleRecord | RawRoleRow): Role {
    return new Role({
      id: record.id,
      name: record.name,
      slug: record.slug,
      description: record.description,
      isSystem: record.isSystem,
      isActive: record.isActive,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
  }
}
