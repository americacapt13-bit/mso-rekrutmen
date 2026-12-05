import { Inject, Injectable } from '@nestjs/common';
import {
  JobApplication as PrismaJobApplicationRecord,
  Prisma,
} from '@prisma/client';
import {
  ApplicationFilterParams,
  DuplicateResourceException,
  IJobApplicationRepository,
  ITransactionContext,
  PaginatedResult,
} from '../../application/ports';
import {
  ACTIVE_APPLICATION_STATUSES,
  ApplicationAlreadyActiveException,
  ApplicationNumber,
  ApplicationStatus,
  InvalidApplicationSubmissionException,
  JobApplication,
} from '../../modules/application/domain';
import {
  mapPrismaDatabaseError,
  PrismaService,
  resolvePrismaClient,
} from '../database';

interface RawJobApplicationRow {
  readonly id: string;
  readonly applicationNumber: string;
  readonly vacancyId: string;
  readonly candidateId: string;
  readonly candidateNameSnapshot: string;
  readonly candidatePhoneSnapshot: string | null;
  readonly status: string;
  readonly appliedAt: Date;
  readonly currentStageChangedAt: Date;
  readonly assignedRecruiterId: string | null;
  readonly coverLetter: string | null;
  readonly rejectionReason: string | null;
  readonly withdrawnReason: string | null;
  readonly privacyConsentAt: Date;
  readonly privacyPolicyId: string | null;
  readonly privacyPolicyVersion: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

function classifyApplicationUniqueViolation(
  error: Prisma.PrismaClientKnownRequestError,
): 'APPLICATION_NUMBER' | 'ACTIVE_APPLICATION' | 'OTHER' {
  if (error.code !== 'P2002') return 'OTHER';

  const meta = error.meta as Record<string, unknown> | undefined;
  const target = meta?.target;
  const message = error.message ?? '';

  const targetList: string[] = Array.isArray(target)
    ? target.filter((v): v is string => typeof v === 'string')
    : typeof target === 'string'
      ? [target]
      : [];

  if (
    targetList.some(
      (t) =>
        t === 'application_number' ||
        t === 'applicationNumber' ||
        t.includes('job_applications_application_number_key'),
    ) ||
    message.includes('job_applications_application_number_key')
  ) {
    return 'APPLICATION_NUMBER';
  }

  if (
    (targetList.includes('candidate_id') &&
      targetList.includes('vacancy_id')) ||
    (targetList.includes('candidateId') && targetList.includes('vacancyId')) ||
    targetList.some((t) =>
      t.includes('uq_active_application_per_candidate_vacancy'),
    ) ||
    message.includes('uq_active_application_per_candidate_vacancy')
  ) {
    return 'ACTIVE_APPLICATION';
  }

  return 'OTHER';
}

@Injectable()
export class PrismaJobApplicationRepository implements IJobApplicationRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  public async findById(
    id: string,
    tx?: ITransactionContext,
  ): Promise<JobApplication | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const row = await client.jobApplication.findUnique({ where: { id } });
      return row ? this.toDomain(row) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByApplicationNumber(
    appNumber: string,
    tx?: ITransactionContext,
  ): Promise<JobApplication | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const row = await client.jobApplication.findUnique({
        where: { applicationNumber: appNumber },
      });
      return row ? this.toDomain(row) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByIdForUpdate(
    id: string,
    tx: ITransactionContext,
  ): Promise<JobApplication | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const rows = await client.$queryRaw<RawJobApplicationRow[]>(
        Prisma.sql`
          SELECT
            id,
            application_number AS "applicationNumber",
            vacancy_id AS "vacancyId",
            candidate_id AS "candidateId",
            candidate_name_snapshot AS "candidateNameSnapshot",
            candidate_phone_snapshot AS "candidatePhoneSnapshot",
            status,
            applied_at AS "appliedAt",
            current_stage_changed_at AS "currentStageChangedAt",
            assigned_recruiter_id AS "assignedRecruiterId",
            cover_letter AS "coverLetter",
            rejection_reason AS "rejectionReason",
            withdrawn_reason AS "withdrawnReason",
            privacy_consent_at AS "privacyConsentAt",
            privacy_policy_id AS "privacyPolicyId",
            privacy_policy_version AS "privacyPolicyVersion",
            created_at AS "createdAt",
            updated_at AS "updatedAt"
          FROM job_applications
          WHERE id = ${id}::uuid
          FOR UPDATE
        `,
      );
      return rows[0] ? this.toDomain(rows[0]) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findActiveByCandidateAndVacancy(
    candidateId: string,
    vacancyId: string,
    tx: ITransactionContext,
  ): Promise<JobApplication | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const row = await client.jobApplication.findFirst({
        where: {
          candidateId,
          vacancyId,
          status: { in: [...ACTIVE_APPLICATION_STATUSES] },
        },
        orderBy: [{ appliedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      });
      return row ? this.toDomain(row) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findLatestByCandidateAndVacancy(
    candidateId: string,
    vacancyId: string,
    tx: ITransactionContext,
  ): Promise<JobApplication | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const row = await client.jobApplication.findFirst({
        where: {
          candidateId,
          vacancyId,
        },
        orderBy: [{ appliedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      });
      return row ? this.toDomain(row) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async save(
    application: JobApplication,
    tx?: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);

    try {
      const existing = await client.jobApplication.findUnique({
        where: { id: application.id },
        select: { id: true },
      });

      if (!existing) {
        if (!application.hasCompleteSubmissionMetadata()) {
          throw new InvalidApplicationSubmissionException(
            'Cannot persist a new job application without complete, valid submission metadata.',
          );
        }

        await client.jobApplication.create({
          data: {
            id: application.id,
            applicationNumber: application.applicationNumber.getValue(),
            vacancyId: application.vacancyId,
            candidateId: application.candidateId,
            candidateNameSnapshot: application.candidateNameSnapshot!,
            candidatePhoneSnapshot: application.candidatePhoneSnapshot,
            status: application.status,
            appliedAt: application.appliedAt,
            currentStageChangedAt: application.currentStageChangedAt,
            assignedRecruiterId: application.assignedRecruiterId,
            coverLetter: application.coverLetter,
            rejectionReason: application.rejectionReason,
            withdrawnReason: application.withdrawnReason,
            privacyConsentAt: application.privacyConsentAt!,
            privacyPolicyId: application.privacyPolicyId,
            privacyPolicyVersion: application.privacyPolicyVersion!,
            createdAt: application.createdAt,
            updatedAt: application.updatedAt,
          },
        });
        return;
      }

      // On update, mutate ONLY operational fields so immutable submission snapshots
      // and privacy consent metadata are never overwritten or erased.
      await client.jobApplication.update({
        where: { id: application.id },
        data: {
          status: application.status,
          currentStageChangedAt: application.currentStageChangedAt,
          assignedRecruiterId: application.assignedRecruiterId,
          rejectionReason: application.rejectionReason,
          withdrawnReason: application.withdrawnReason,
          updatedAt: application.updatedAt,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        const kind = classifyApplicationUniqueViolation(error);
        if (kind === 'APPLICATION_NUMBER') {
          throw new DuplicateResourceException(
            'DUPLICATE_APPLICATION_NUMBER',
            `Job application number "${application.applicationNumber.getValue()}" already exists.`,
          );
        }
        if (kind === 'ACTIVE_APPLICATION') {
          throw new ApplicationAlreadyActiveException(
            application.candidateId,
            application.vacancyId,
            application.status,
          );
        }
      }
      throw mapPrismaDatabaseError(error);
    }
  }

  public async updateStatus(
    id: string,
    status: string,
    changedAt: Date,
    tx?: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      await client.jobApplication.update({
        where: { id },
        data: {
          status,
          currentStageChangedAt: changedAt,
          updatedAt: changedAt,
        },
      });
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async assignRecruiter(
    applicationId: string,
    recruiterId: string,
    tx?: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      await client.jobApplication.update({
        where: { id: applicationId },
        data: {
          assignedRecruiterId: recruiterId,
          updatedAt: new Date(),
        },
      });
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findPaginated(
    params: ApplicationFilterParams,
  ): Promise<PaginatedResult<JobApplication>> {
    const search = params.search?.trim();

    const where: Prisma.JobApplicationWhereInput = {
      ...(params.vacancyId ? { vacancyId: params.vacancyId } : {}),
      ...(params.status ? { status: params.status } : {}),
      ...(params.assignedRecruiterId
        ? { assignedRecruiterId: params.assignedRecruiterId }
        : {}),
      ...(search
        ? {
            OR: [
              {
                applicationNumber: {
                  contains: search,
                  mode: 'insensitive' as const,
                },
              },
              {
                candidateNameSnapshot: {
                  contains: search,
                  mode: 'insensitive' as const,
                },
              },
            ],
          }
        : {}),
    };

    try {
      const [rows, totalCount] = await Promise.all([
        this.prisma.jobApplication.findMany({
          where,
          skip: params.skip,
          take: params.take,
          orderBy: [
            { appliedAt: 'desc' },
            { createdAt: 'desc' },
            { id: 'desc' },
          ],
        }),
        this.prisma.jobApplication.count({ where }),
      ]);

      return {
        items: rows.map((row) => this.toDomain(row)),
        totalCount,
      };
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  private toDomain(
    row: PrismaJobApplicationRecord | RawJobApplicationRow,
  ): JobApplication {
    return new JobApplication({
      id: row.id,
      applicationNumber: ApplicationNumber.create(row.applicationNumber),
      candidateId: row.candidateId,
      vacancyId: row.vacancyId,
      status: row.status as ApplicationStatus,
      submittedAt: row.appliedAt,
      appliedAt: row.appliedAt,
      currentStageChangedAt: row.currentStageChangedAt,
      assignedRecruiterId: row.assignedRecruiterId,
      rejectionReason: row.rejectionReason,
      withdrawnReason: row.withdrawnReason,
      candidateNameSnapshot: row.candidateNameSnapshot,
      candidatePhoneSnapshot: row.candidatePhoneSnapshot,
      coverLetter: row.coverLetter,
      privacyConsentAt: row.privacyConsentAt,
      privacyPolicyId: row.privacyPolicyId ?? null,
      privacyPolicyVersion: row.privacyPolicyVersion,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  }
}
