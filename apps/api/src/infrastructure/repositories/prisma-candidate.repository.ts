import { Inject, Injectable } from '@nestjs/common';
import {
  CandidateProfile as PrismaCandidateProfileRecord,
  Prisma,
} from '@prisma/client';
import {
  CandidateFilterParams,
  CandidateScopedDetailProjection,
  CandidateSummaryProjection,
  ICandidateRepository,
  ITransactionContext,
  PaginatedResult,
} from '../../application/ports';
import {
  CandidateProfile,
  DuplicateCandidateEmailException,
} from '../../modules/candidate/domain';
import { EmailAddress } from '../../modules/identity-access/domain';
import {
  mapPrismaDatabaseError,
  PrismaService,
  resolvePrismaClient,
} from '../database';

interface RawCandidateProfileRow {
  readonly id: string;
  readonly userId: string | null;
  readonly name: string;
  readonly email: string;
  readonly phone: string | null;
  readonly dateOfBirth: Date | null;
  readonly address: string | null;
  readonly linkedinUrl: string | null;
  readonly portfolioUrl: string | null;
  readonly summary: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

function isCandidateEmailUniqueViolation(
  error: Prisma.PrismaClientKnownRequestError,
): boolean {
  if (error.code !== 'P2002') return false;

  const target = (error.meta as Record<string, unknown> | undefined)?.target;
  if (Array.isArray(target)) {
    return (
      target.length === 1 &&
      typeof target[0] === 'string' &&
      (target[0] === 'email' ||
        target[0].includes('candidate_profiles_email_key'))
    );
  }
  if (typeof target === 'string') {
    return (
      target === 'email' || target.includes('candidate_profiles_email_key')
    );
  }
  return false;
}

function buildCandidateWhere(
  params: CandidateFilterParams,
): Prisma.CandidateProfileWhereInput {
  const search = params.search?.trim();

  return {
    ...(params.assignedRecruiterId
      ? {
          applications: {
            some: {
              assignedRecruiterId: params.assignedRecruiterId,
            },
          },
        }
      : {}),
    ...(search
      ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' as const } },
            { email: { contains: search, mode: 'insensitive' as const } },
          ],
        }
      : {}),
  };
}

@Injectable()
export class PrismaCandidateRepository implements ICandidateRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  public async findById(
    id: string,
    tx?: ITransactionContext,
  ): Promise<CandidateProfile | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const row = await client.candidateProfile.findUnique({ where: { id } });
      return row ? this.toDomain(row) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByEmail(
    normalizedEmail: string,
    tx?: ITransactionContext,
  ): Promise<CandidateProfile | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    const canonicalEmail = EmailAddress.create(normalizedEmail).getValue();
    try {
      const row = await client.candidateProfile.findUnique({
        where: { email: canonicalEmail },
      });
      return row ? this.toDomain(row) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  /**
   * Atomically inserts a new candidate profile or returns the existing profile
   * matching the normalized email without modifying any existing fields.
   * Uses PostgreSQL ON CONFLICT DO NOTHING + follow-up SELECT to avoid aborting
   * the caller's transaction on concurrent same-email submissions.
   */
  public async findOrCreateByEmail(
    profile: CandidateProfile,
    tx: ITransactionContext,
  ): Promise<CandidateProfile> {
    const client = resolvePrismaClient(this.prisma, tx);
    const canonicalEmail = profile.email.getValue();

    try {
      const inserted = await client.$queryRaw<RawCandidateProfileRow[]>(
        Prisma.sql`
          INSERT INTO candidate_profiles (
            id,
            user_id,
            name,
            email,
            phone,
            date_of_birth,
            address,
            linkedin_url,
            portfolio_url,
            summary,
            created_at,
            updated_at
          ) VALUES (
            ${profile.id}::uuid,
            ${profile.userId}::uuid,
            ${profile.name},
            ${canonicalEmail},
            ${profile.phone},
            ${profile.dateOfBirth}::date,
            ${profile.address},
            ${profile.linkedinUrl},
            ${profile.portfolioUrl},
            ${profile.summary},
            ${profile.createdAt},
            ${profile.updatedAt}
          )
          ON CONFLICT (email) DO NOTHING
          RETURNING
            id,
            user_id AS "userId",
            name,
            email,
            phone,
            date_of_birth AS "dateOfBirth",
            address,
            linkedin_url AS "linkedinUrl",
            portfolio_url AS "portfolioUrl",
            summary,
            created_at AS "createdAt",
            updated_at AS "updatedAt"
        `,
      );

      if (inserted[0]) {
        return this.toDomain(inserted[0]);
      }

      const existing = await client.candidateProfile.findUnique({
        where: { email: canonicalEmail },
      });
      if (!existing) {
        throw new Error(
          'Candidate profile conflict detected during atomic find-or-create, but the existing record could not be loaded within the active transaction.',
        );
      }
      return this.toDomain(existing);
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async updateEmail(
    candidateId: string,
    newNormalizedEmail: string,
    tx?: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    const canonicalEmail = EmailAddress.create(newNormalizedEmail).getValue();

    try {
      await client.candidateProfile.update({
        where: { id: candidateId },
        data: {
          email: canonicalEmail,
          updatedAt: new Date(),
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        isCandidateEmailUniqueViolation(error)
      ) {
        throw new DuplicateCandidateEmailException(canonicalEmail);
      }
      throw mapPrismaDatabaseError(error);
    }
  }

  public async save(
    profile: CandidateProfile,
    tx?: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    const canonicalEmail = profile.email.getValue();
    const data = {
      userId: profile.userId,
      name: profile.name,
      email: canonicalEmail,
      phone: profile.phone,
      dateOfBirth: profile.dateOfBirth,
      address: profile.address,
      linkedinUrl: profile.linkedinUrl,
      portfolioUrl: profile.portfolioUrl,
      summary: profile.summary,
      updatedAt: profile.updatedAt,
    };

    try {
      await client.candidateProfile.upsert({
        where: { id: profile.id },
        create: {
          id: profile.id,
          ...data,
          createdAt: profile.createdAt,
        },
        update: data,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        isCandidateEmailUniqueViolation(error)
      ) {
        throw new DuplicateCandidateEmailException(canonicalEmail);
      }
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findPaginated(
    params: CandidateFilterParams,
  ): Promise<PaginatedResult<CandidateProfile>> {
    const where = buildCandidateWhere(params);

    try {
      const [rows, totalCount] = await Promise.all([
        this.prisma.candidateProfile.findMany({
          where,
          skip: params.skip,
          take: params.take,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
        this.prisma.candidateProfile.count({ where }),
      ]);

      return {
        items: rows.map((row) => this.toDomain(row)),
        totalCount,
      };
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findPaginatedSummaries(
    params: CandidateFilterParams,
  ): Promise<PaginatedResult<CandidateSummaryProjection>> {
    const where = buildCandidateWhere(params);

    try {
      const [rows, totalCount] = await Promise.all([
        this.prisma.candidateProfile.findMany({
          where,
          skip: params.skip,
          take: params.take,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: {
            id: true,
            name: true,
            email: true,
            createdAt: true,
            _count: {
              select: {
                applications: params.assignedRecruiterId
                  ? { where: { assignedRecruiterId: params.assignedRecruiterId } }
                  : true,
              },
            },
          },
        }),
        this.prisma.candidateProfile.count({ where }),
      ]);

      return {
        items: rows.map((row) => ({
          id: row.id,
          name: row.name,
          email: row.email,
          applicationCount: row._count.applications,
          createdAt: row.createdAt,
        })),
        totalCount,
      };
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async countApplicationsByCandidateId(
    candidateId: string,
    tx?: ITransactionContext,
  ): Promise<number> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      return await client.jobApplication.count({
        where: { candidateId },
      });
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findScopedDetailById(
    candidateId: string,
    params?: { readonly assignedRecruiterId?: string },
    tx?: ITransactionContext,
  ): Promise<CandidateScopedDetailProjection | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    const assignedRecruiterId = params?.assignedRecruiterId;

    try {
      const row = await client.candidateProfile.findFirst({
        where: {
          id: candidateId,
          ...(assignedRecruiterId
            ? {
                applications: {
                  some: { assignedRecruiterId },
                },
              }
            : {}),
        },
        include: {
          _count: {
            select: {
              applications: assignedRecruiterId
                ? { where: { assignedRecruiterId } }
                : true,
            },
          },
        },
      });

      if (!row) {
        return null;
      }

      return {
        profile: this.toDomain(row),
        applicationCount: row._count.applications,
      };
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async isAssignedToRecruiter(
    candidateId: string,
    recruiterUserId: string,
    tx?: ITransactionContext,
  ): Promise<boolean> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const match = await client.jobApplication.findFirst({
        where: {
          candidateId,
          assignedRecruiterId: recruiterUserId,
        },
        select: { id: true },
      });
      return match !== null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  /**
   * Interviewer assignment schema (`interview_assignments`) is scheduled for Stage 4D.
   * Per approved Stage 4B.2 design, `interviews.scheduledById` and `interview_feedback`
   * MUST NOT be used as proof of interviewer assignment; this check fails closed (false).
   */
  public async isAssignedToInterviewer(
    _candidateId: string,
    _interviewerUserId: string,
    tx?: ITransactionContext,
  ): Promise<boolean> {
    resolvePrismaClient(this.prisma, tx);
    return false;
  }

  private toDomain(
    row: PrismaCandidateProfileRecord | RawCandidateProfileRow,
  ): CandidateProfile {
    return new CandidateProfile({
      id: row.id,
      userId: row.userId,
      name: row.name,
      email: EmailAddress.create(row.email),
      phone: row.phone,
      dateOfBirth: row.dateOfBirth,
      address: row.address,
      linkedinUrl: row.linkedinUrl,
      portfolioUrl: row.portfolioUrl,
      summary: row.summary,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  }
}
