import { Inject, Injectable } from '@nestjs/common';
import { Department as PrismaDepartmentRecord, Prisma } from '@prisma/client';
import {
  DepartmentFilterParams,
  DepartmentRecord,
  DuplicateResourceException,
  IDepartmentRepository,
  ITransactionContext,
  PaginatedResult,
} from '../../application/ports';
import {
  mapPrismaDatabaseError,
  PrismaService,
  resolvePrismaClient,
} from '../database';

interface RawDepartmentRow {
  readonly id: string;
  readonly name: string;
  readonly code: string;
  readonly description: string | null;
  readonly isActive: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

function isDepartmentCodeUniqueViolation(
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
      target[0] === 'code'
    );
  }
  if (typeof target === 'string') {
    return target.includes('departments_code_key') || target === 'code';
  }
  return false;
}

@Injectable()
export class PrismaDepartmentRepository implements IDepartmentRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  public async findById(
    id: string,
    tx?: ITransactionContext,
  ): Promise<DepartmentRecord | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const record = await client.department.findUnique({ where: { id } });
      return record ? this.toRecord(record) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByIdForShare(
    id: string,
    tx?: ITransactionContext,
  ): Promise<DepartmentRecord | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const rows = await client.$queryRaw<RawDepartmentRow[]>(
        Prisma.sql`
          SELECT
            id,
            name,
            code,
            description,
            is_active AS "isActive",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
          FROM departments
          WHERE id = ${id}::uuid
          FOR SHARE
        `,
      );
      const row = rows[0];
      return row ? this.toRecord(row) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByIdForUpdate(
    id: string,
    tx?: ITransactionContext,
  ): Promise<DepartmentRecord | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const rows = await client.$queryRaw<RawDepartmentRow[]>(
        Prisma.sql`
          SELECT
            id,
            name,
            code,
            description,
            is_active AS "isActive",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
          FROM departments
          WHERE id = ${id}::uuid
          FOR UPDATE
        `,
      );
      const row = rows[0];
      return row ? this.toRecord(row) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByCode(
    code: string,
    tx?: ITransactionContext,
  ): Promise<DepartmentRecord | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    const normalized = code.trim().toUpperCase();
    try {
      const record = await client.department.findUnique({
        where: { code: normalized },
      });
      return record ? this.toRecord(record) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findAll(
    includeInactive = false,
    tx?: ITransactionContext,
  ): Promise<DepartmentRecord[]> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const records = await client.department.findMany({
        where: includeInactive ? undefined : { isActive: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      return records.map((record) => this.toRecord(record));
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findPaginated(
    params: DepartmentFilterParams,
    tx?: ITransactionContext,
  ): Promise<PaginatedResult<DepartmentRecord>> {
    const client = resolvePrismaClient(this.prisma, tx);
    const search = params.search?.trim();

    const where: Prisma.DepartmentWhereInput = {
      ...(params.includeInactive ? {} : { isActive: true }),
      ...(search && search.length > 0
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { code: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    try {
      if (tx) {
        const records = await client.department.findMany({
          where,
          skip: params.skip,
          take: params.take,
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
        });
        const totalCount = await client.department.count({ where });
        return {
          items: records.map((record) => this.toRecord(record)),
          totalCount,
        };
      }

      const [records, totalCount] = await Promise.all([
        client.department.findMany({
          where,
          skip: params.skip,
          take: params.take,
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
        }),
        client.department.count({ where }),
      ]);

      return {
        items: records.map((record) => this.toRecord(record)),
        totalCount,
      };
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async save(
    dept: DepartmentRecord,
    tx?: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      await client.department.upsert({
        where: { id: dept.id },
        create: {
          id: dept.id,
          name: dept.name,
          code: dept.code,
          description: dept.description,
          isActive: dept.isActive,
          createdAt: dept.createdAt,
          updatedAt: dept.updatedAt,
        },
        update: {
          name: dept.name,
          code: dept.code,
          description: dept.description,
          isActive: dept.isActive,
          updatedAt: dept.updatedAt,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        isDepartmentCodeUniqueViolation(error)
      ) {
        throw new DuplicateResourceException(
          'DUPLICATE_DEPARTMENT_CODE',
          `Department with code "${dept.code}" already exists.`,
        );
      }
      throw mapPrismaDatabaseError(error);
    }
  }

  private toRecord(
    row: PrismaDepartmentRecord | RawDepartmentRow,
  ): DepartmentRecord {
    return {
      id: row.id,
      name: row.name,
      code: row.code,
      description: row.description,
      isActive: row.isActive,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
