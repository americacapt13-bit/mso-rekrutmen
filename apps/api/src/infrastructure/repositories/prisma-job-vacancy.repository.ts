import { Inject, Injectable } from '@nestjs/common';
import { JobVacancy as PrismaJobVacancyRecord, Prisma } from '@prisma/client';
import {
  DuplicateResourceException,
  IJobVacancyRepository,
  ITransactionContext,
  InternalVacancyFilterParams,
  PaginatedResult,
  PublicVacancyFilterParams,
} from '../../application/ports';
import {
  EmploymentType,
  JobVacancy,
  VacancySlug,
  VacancyStatus,
} from '../../modules/vacancy/domain';
import {
  mapPrismaDatabaseError,
  PrismaService,
  resolvePrismaClient,
} from '../database';

interface RawJobVacancyRow {
  readonly id: string;
  readonly departmentId: string;
  readonly title: string;
  readonly slug: string;
  readonly description: string;
  readonly requirements: string;
  readonly employmentType: string;
  readonly workLocation: string;
  readonly status: string;
  readonly quota: number | null;
  readonly publishedAt: Date | null;
  readonly closingAt: Date | null;
  readonly closedAt: Date | null;
  readonly closedById: string | null;
  readonly createdById: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

function isVacancySlugUniqueViolation(
  error: Prisma.PrismaClientKnownRequestError,
): boolean {
  if (error.code !== 'P2002') return false;

  const target = (error.meta as Record<string, unknown> | undefined)?.target;
  if (Array.isArray(target)) {
    return (
      target.length === 1 &&
      typeof target[0] === 'string' &&
      (target[0] === 'slug' || target[0].includes('job_vacancies_slug_key'))
    );
  }
  if (typeof target === 'string') {
    return target === 'slug' || target.includes('job_vacancies_slug_key');
  }
  return false;
}

@Injectable()
export class PrismaJobVacancyRepository implements IJobVacancyRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  public async findById(
    id: string,
    tx?: ITransactionContext,
  ): Promise<JobVacancy | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const row = await client.jobVacancy.findUnique({ where: { id } });
      return row ? this.toDomain(row) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findBySlug(
    slug: string,
    tx?: ITransactionContext,
  ): Promise<JobVacancy | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const row = await client.jobVacancy.findUnique({ where: { slug } });
      return row ? this.toDomain(row) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByIdForUpdate(
    id: string,
    tx: ITransactionContext,
  ): Promise<JobVacancy | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const rows = await client.$queryRaw<RawJobVacancyRow[]>(
        Prisma.sql`
          SELECT
            id,
            department_id AS "departmentId",
            title,
            slug,
            description,
            requirements,
            employment_type AS "employmentType",
            work_location AS "workLocation",
            status,
            quota,
            published_at AS "publishedAt",
            closing_at AS "closingAt",
            closed_at AS "closedAt",
            closed_by_id AS "closedById",
            created_by_id AS "createdById",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
          FROM job_vacancies
          WHERE id = ${id}::uuid
          FOR UPDATE
        `,
      );
      return rows[0] ? this.toDomain(rows[0]) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByIdForShare(
    id: string,
    tx: ITransactionContext,
  ): Promise<JobVacancy | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const rows = await client.$queryRaw<RawJobVacancyRow[]>(
        Prisma.sql`
          SELECT
            id,
            department_id AS "departmentId",
            title,
            slug,
            description,
            requirements,
            employment_type AS "employmentType",
            work_location AS "workLocation",
            status,
            quota,
            published_at AS "publishedAt",
            closing_at AS "closingAt",
            closed_at AS "closedAt",
            closed_by_id AS "closedById",
            created_by_id AS "createdById",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
          FROM job_vacancies
          WHERE id = ${id}::uuid
          FOR SHARE
        `,
      );
      return rows[0] ? this.toDomain(rows[0]) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async save(
    vacancy: JobVacancy,
    tx?: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    const data = {
      departmentId: vacancy.departmentId,
      title: vacancy.title,
      slug: vacancy.slug.getValue(),
      description: vacancy.description,
      requirements: vacancy.requirements,
      employmentType: vacancy.employmentType,
      workLocation: vacancy.workLocation,
      status: vacancy.status,
      quota: vacancy.quota,
      publishedAt: vacancy.publishedAt,
      closingAt: vacancy.closingAt,
      closedAt: vacancy.closedAt,
      closedById: vacancy.closedById,
      createdById: vacancy.createdById,
      updatedAt: vacancy.updatedAt,
    };

    try {
      await client.jobVacancy.upsert({
        where: { id: vacancy.id },
        create: {
          id: vacancy.id,
          ...data,
          createdAt: vacancy.createdAt,
        },
        update: data,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        isVacancySlugUniqueViolation(error)
      ) {
        throw new DuplicateResourceException(
          'DUPLICATE_VACANCY_SLUG',
          `Job vacancy with slug "${vacancy.slug.getValue()}" already exists.`,
        );
      }
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findPublicOpenVacancies(
    params: PublicVacancyFilterParams,
  ): Promise<PaginatedResult<JobVacancy>> {
    const client = this.prisma;
    const search = params.search?.trim();

    const where: Prisma.JobVacancyWhereInput = {
      status: 'PUBLISHED',
      publishedAt: { not: null, lte: params.now },
      closedAt: null,
      ...(params.departmentId ? { departmentId: params.departmentId } : {}),
      ...(params.employmentType ? { employmentType: params.employmentType } : {}),
      AND: [
        {
          OR: [
            { closingAt: null },
            { closingAt: { gt: params.now } },
          ],
        },
        ...(search
          ? [{
              OR: [
                { title: { contains: search, mode: 'insensitive' as const } },
                { workLocation: { contains: search, mode: 'insensitive' as const } },
              ],
            }]
          : []),
      ],
    };

    try {
      const [rows, totalCount] = await Promise.all([
        client.jobVacancy.findMany({
          where,
          skip: params.skip,
          take: params.take,
          orderBy: [{ publishedAt: 'desc' }, { id: 'asc' }],
        }),
        client.jobVacancy.count({ where }),
      ]);
      return { items: rows.map((row) => this.toDomain(row)), totalCount };
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findInternalVacancies(
    params: InternalVacancyFilterParams,
  ): Promise<PaginatedResult<JobVacancy>> {
    const client = this.prisma;
    const search = params.search?.trim();

    const where: Prisma.JobVacancyWhereInput = {
      ...(params.status ? { status: params.status } : {}),
      ...(params.departmentId ? { departmentId: params.departmentId } : {}),
      ...(params.employmentType ? { employmentType: params.employmentType } : {}),
      ...(search
        ? {
            OR: [
              { title: { contains: search, mode: 'insensitive' } },
              { slug: { contains: search, mode: 'insensitive' } },
              { workLocation: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    try {
      const [rows, totalCount] = await Promise.all([
        client.jobVacancy.findMany({
          where,
          skip: params.skip,
          take: params.take,
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        }),
        client.jobVacancy.count({ where }),
      ]);
      return { items: rows.map((row) => this.toDomain(row)), totalCount };
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  private toDomain(
    row: PrismaJobVacancyRecord | RawJobVacancyRow,
  ): JobVacancy {
    return new JobVacancy({
      id: row.id,
      departmentId: row.departmentId,
      title: row.title,
      slug: VacancySlug.create(row.slug),
      description: row.description,
      requirements: row.requirements,
      employmentType: row.employmentType as EmploymentType,
      workLocation: row.workLocation,
      quota: row.quota,
      status: row.status as VacancyStatus,
      publishedAt: row.publishedAt,
      closingAt: row.closingAt,
      closedAt: row.closedAt,
      closedById: row.closedById,
      createdById: row.createdById,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  }
}
