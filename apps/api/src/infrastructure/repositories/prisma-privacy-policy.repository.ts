import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  EntityNotFoundException,
  ITransactionContext,
  PaginatedResult,
} from '../../application/ports';
import {
  InvalidPrivacyPolicyInputException,
  InvalidPrivacyPolicyRevisionException,
  InvalidPrivacyPolicyTimestampException,
  InvalidPrivacyPolicyTransitionException,
  PRIVACY_POLICY_MAX_REVISION,
  PrivacyPolicy,
  PrivacyPolicyStatus,
  PrivacyPolicyVersion,
  PublishedPolicyImmutableException,
  isValidPrivacyPolicyStatus,
} from '../../modules/privacy-policy/domain';
import {
  IPrivacyPolicyRepository,
  ListPrivacyPoliciesFilter,
  ListPrivacyPolicyConsentsFilter,
  PrivacyPolicyConsentSummary,
  PrivacyPolicyRevisionConflictException,
  PrivacyPolicySummaryRecord,
} from '../../modules/privacy-policy/application';
import {
  InvalidTransactionContextException,
  PrismaService,
  PrismaTransactionContext,
  resolvePrismaClient,
} from '../database';
import {
  RawPrivacyPolicyRow,
  mapPrivacyPolicyDatabaseError,
  toCreateDraftPersistenceData,
  toPrivacyPolicyConsentSummary,
  toPrivacyPolicyDomain,
  toPrivacyPolicySummaryRecord,
} from './privacy-policy.mapper';

export const PRIVACY_POLICY_MAX_PAGE_SIZE = 100;
const INT32_MAX = 2_147_483_647;
const CANONICAL_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertSafeUuid(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || !CANONICAL_UUID_REGEX.test(value)) {
    throw new InvalidPrivacyPolicyInputException(
      `${fieldName} must be a valid canonical UUID.`,
    );
  }
  return value;
}

function assertSafeRevision(value: unknown, fieldName: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > PRIVACY_POLICY_MAX_REVISION
  ) {
    throw new InvalidPrivacyPolicyRevisionException(
      `${fieldName} must be a positive 32-bit integer between 1 and ${PRIVACY_POLICY_MAX_REVISION}.`,
    );
  }
  return value;
}

function assertSafePagination(skip: number, take: number): void {
  if (
    typeof skip !== 'number' ||
    !Number.isSafeInteger(skip) ||
    skip < 0 ||
    skip > INT32_MAX
  ) {
    throw new InvalidPrivacyPolicyInputException(
      `Pagination skip must be an integer between 0 and ${INT32_MAX}.`,
    );
  }
  if (
    typeof take !== 'number' ||
    !Number.isSafeInteger(take) ||
    take < 1 ||
    take > PRIVACY_POLICY_MAX_PAGE_SIZE
  ) {
    throw new InvalidPrivacyPolicyInputException(
      `Pagination take must be an integer between 1 and ${PRIVACY_POLICY_MAX_PAGE_SIZE}.`,
    );
  }
}

function requireTransactionContext(
  tx: ITransactionContext | undefined,
): PrismaTransactionContext {
  if (!(tx instanceof PrismaTransactionContext)) {
    throw new InvalidTransactionContextException(
      'A valid active PrismaTransactionContext is required for this PrivacyPolicy persistence operation.',
    );
  }
  return tx;
}

@Injectable()
export class PrismaPrivacyPolicyRepository implements IPrivacyPolicyRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  public async findById(
    id: string,
    tx?: ITransactionContext,
  ): Promise<PrivacyPolicy | null> {
    assertSafeUuid(id, 'id');
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const row = await client.privacyPolicy.findUnique({
        where: { id },
      });
      return row ? toPrivacyPolicyDomain(row) : null;
    } catch (error) {
      throw mapPrivacyPolicyDatabaseError(error);
    }
  }

  public async findByIdForUpdate(
    id: string,
    tx: ITransactionContext,
  ): Promise<PrivacyPolicy | null> {
    assertSafeUuid(id, 'id');
    const txContext = requireTransactionContext(tx);
    try {
      const rows = await txContext.client.$queryRaw<RawPrivacyPolicyRow[]>(
        Prisma.sql`
          SELECT
            id,
            version,
            title,
            content,
            content_format AS "contentFormat",
            content_sha256 AS "contentSha256",
            status,
            change_notes AS "changeNotes",
            revision,
            created_by_id AS "createdById",
            updated_by_id AS "updatedById",
            published_by_id AS "publishedById",
            created_at AS "createdAt",
            updated_at AS "updatedAt",
            published_at AS "publishedAt",
            archived_at AS "archivedAt"
          FROM privacy_policies
          WHERE id = ${id}::uuid
          FOR UPDATE
        `,
      );
      return rows[0] ? toPrivacyPolicyDomain(rows[0]) : null;
    } catch (error) {
      throw mapPrivacyPolicyDatabaseError(error);
    }
  }

  public async findByVersion(
    version: string,
    tx?: ITransactionContext,
  ): Promise<PrivacyPolicy | null> {
    if (typeof version !== 'string' || version.length === 0) {
      return null;
    }
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const row = await client.privacyPolicy.findUnique({
        where: { version },
      });
      return row ? toPrivacyPolicyDomain(row) : null;
    } catch (error) {
      throw mapPrivacyPolicyDatabaseError(error);
    }
  }

  public async findActive(
    tx?: ITransactionContext,
  ): Promise<PrivacyPolicy | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const rows = await client.privacyPolicy.findMany({
        where: { status: PrivacyPolicyStatus.ACTIVE },
        take: 2,
      });
      if (rows.length === 0) {
        return null;
      }
      if (rows.length > 1) {
        throw new InvalidPrivacyPolicyTransitionException(
          'Database integrity violation: multiple ACTIVE privacy policies detected.',
        );
      }
      return toPrivacyPolicyDomain(rows[0]!);
    } catch (error) {
      throw mapPrivacyPolicyDatabaseError(error);
    }
  }

  /**
   * Paginated summary query with explicit minimal `select` projection (excludes `content`,
   * `contentSha256`, and `changeNotes`).
   * Consistency note: under PostgreSQL default READ COMMITTED isolation, the batched `count`
   * and `findMany` queries execute in a single transaction round-trip without REPEATABLE READ
   * snapshot locking; concurrent writes between statements may shift totals slightly.
   */
  public async findPaginated(
    params: ListPrivacyPoliciesFilter,
  ): Promise<PaginatedResult<PrivacyPolicySummaryRecord>> {
    assertSafePagination(params.skip, params.take);
    if (
      params.status !== undefined &&
      !isValidPrivacyPolicyStatus(params.status)
    ) {
      throw new InvalidPrivacyPolicyInputException(
        `Invalid privacy policy status filter "${String(params.status)}".`,
      );
    }

    const where: Prisma.PrivacyPolicyWhereInput = params.status
      ? { status: params.status }
      : {};

    try {
      const [totalCount, rows] = await this.prisma.$transaction([
        this.prisma.privacyPolicy.count({ where }),
        this.prisma.privacyPolicy.findMany({
          where,
          select: {
            id: true,
            version: true,
            title: true,
            contentFormat: true,
            status: true,
            revision: true,
            createdById: true,
            updatedById: true,
            publishedById: true,
            createdAt: true,
            updatedAt: true,
            publishedAt: true,
            archivedAt: true,
          },
          orderBy: [
            { status: 'asc' },
            { publishedAt: { sort: 'desc', nulls: 'last' } },
            { createdAt: 'desc' },
            { id: 'desc' },
          ],
          skip: params.skip,
          take: params.take,
        }),
      ]);

      return {
        items: rows.map(toPrivacyPolicySummaryRecord),
        totalCount,
      };
    } catch (error) {
      throw mapPrivacyPolicyDatabaseError(error);
    }
  }

  public async findHighestVersion(
    tx?: ITransactionContext,
  ): Promise<PrivacyPolicyVersion | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const rows = await client.$queryRaw<Array<{ version: string }>>(
        Prisma.sql`
          SELECT version
          FROM privacy_policies
          ORDER BY
            split_part(version, '.', 1)::int4 DESC,
            split_part(version, '.', 2)::int4 DESC
          LIMIT 1
        `,
      );
      return rows[0] ? PrivacyPolicyVersion.create(rows[0].version) : null;
    } catch (error) {
      throw mapPrivacyPolicyDatabaseError(error);
    }
  }

  public async createDraft(
    policy: PrivacyPolicy,
    tx: ITransactionContext,
  ): Promise<void> {
    const txContext = requireTransactionContext(tx);
    const data = toCreateDraftPersistenceData(policy);
    try {
      await txContext.client.privacyPolicy.create({ data });
    } catch (error) {
      throw mapPrivacyPolicyDatabaseError(error, {
        version: policy.version.getValue(),
      });
    }
  }

  public async updateDraft(
    policy: PrivacyPolicy,
    expectedRevision: number,
    tx: ITransactionContext,
  ): Promise<void> {
    const txContext = requireTransactionContext(tx);
    assertSafeRevision(expectedRevision, 'expectedRevision');

    if (policy.status !== PrivacyPolicyStatus.DRAFT) {
      throw new PublishedPolicyImmutableException(
        'Only DRAFT privacy policies can be updated.',
      );
    }
    if (policy.revision !== expectedRevision + 1) {
      throw new InvalidPrivacyPolicyRevisionException(
        `Updated draft revision (${policy.revision}) must equal expectedRevision + 1 (${expectedRevision + 1}).`,
      );
    }
    if (!policy.updatedById) {
      throw new InvalidPrivacyPolicyInputException(
        'updateDraft requires a valid updatedById.',
      );
    }

    try {
      const result = await txContext.client.privacyPolicy.updateMany({
        where: {
          id: policy.id,
          status: PrivacyPolicyStatus.DRAFT,
          revision: expectedRevision,
        },
        data: {
          version: policy.version.getValue(),
          title: policy.title,
          content: policy.content,
          contentSha256: policy.contentSha256,
          changeNotes: policy.changeNotes,
          revision: policy.revision,
          updatedById: policy.updatedById,
          updatedAt: policy.updatedAt,
        },
      });

      if (result.count === 1) {
        return;
      }

      await this.classifyDraftMutationConflict(
        policy.id,
        expectedRevision,
        txContext,
      );
    } catch (error) {
      throw mapPrivacyPolicyDatabaseError(error, {
        version: policy.version.getValue(),
      });
    }
  }

  public async deleteDraft(
    id: string,
    expectedRevision: number,
    tx: ITransactionContext,
  ): Promise<void> {
    assertSafeUuid(id, 'id');
    assertSafeRevision(expectedRevision, 'expectedRevision');
    const txContext = requireTransactionContext(tx);

    try {
      const result = await txContext.client.privacyPolicy.deleteMany({
        where: {
          id,
          status: PrivacyPolicyStatus.DRAFT,
          revision: expectedRevision,
        },
      });

      if (result.count === 1) {
        return;
      }

      await this.classifyDraftMutationConflict(id, expectedRevision, txContext);
    } catch (error) {
      throw mapPrivacyPolicyDatabaseError(error);
    }
  }

  public async archiveActive(
    activeId: string,
    archivedAt: Date,
    tx: ITransactionContext,
  ): Promise<void> {
    assertSafeUuid(activeId, 'activeId');
    if (!(archivedAt instanceof Date) || Number.isNaN(archivedAt.getTime())) {
      throw new InvalidPrivacyPolicyTimestampException(
        'archiveActive requires a valid archivedAt Date.',
      );
    }
    const txContext = requireTransactionContext(tx);
    const exactArchivedAt = new Date(archivedAt.getTime());

    try {
      const result = await txContext.client.privacyPolicy.updateMany({
        where: {
          id: activeId,
          status: PrivacyPolicyStatus.ACTIVE,
        },
        data: {
          status: PrivacyPolicyStatus.ARCHIVED,
          archivedAt: exactArchivedAt,
          updatedAt: new Date(exactArchivedAt.getTime()),
        },
      });

      if (result.count === 1) {
        return;
      }

      const existing = await txContext.client.privacyPolicy.findUnique({
        where: { id: activeId },
        select: { id: true, status: true },
      });
      if (!existing) {
        throw new EntityNotFoundException('PrivacyPolicy', activeId);
      }
      throw new InvalidPrivacyPolicyTransitionException(
        `Cannot archive privacy policy "${activeId}" from status "${existing.status}".`,
      );
    } catch (error) {
      throw mapPrivacyPolicyDatabaseError(error);
    }
  }

  public async activateDraft(
    draft: PrivacyPolicy,
    expectedRevision: number,
    tx: ITransactionContext,
  ): Promise<void> {
    assertSafeRevision(expectedRevision, 'expectedRevision');
    const txContext = requireTransactionContext(tx);

    if (
      draft.status !== PrivacyPolicyStatus.ACTIVE ||
      !draft.publishedById ||
      !draft.publishedAt ||
      draft.archivedAt !== null
    ) {
      throw new InvalidPrivacyPolicyTransitionException(
        'activateDraft requires a PrivacyPolicy aggregate transitioned via publish() to ACTIVE with publishedById and publishedAt.',
      );
    }
    if (draft.revision !== expectedRevision) {
      throw new InvalidPrivacyPolicyRevisionException(
        `Activated policy revision (${draft.revision}) must equal expectedRevision (${expectedRevision}).`,
      );
    }
    if (draft.updatedAt.getTime() !== draft.publishedAt.getTime()) {
      throw new InvalidPrivacyPolicyTimestampException(
        'activateDraft requires updatedAt to equal publishedAt.',
      );
    }

    const exactPublishedAt = new Date(draft.publishedAt.getTime());

    try {
      // Conditional mutation verifies persisted status, expectedRevision, AND reviewed draft fields
      // so activation can never silently publish content different from the supplied aggregate.
      const result = await txContext.client.privacyPolicy.updateMany({
        where: {
          id: draft.id,
          status: PrivacyPolicyStatus.DRAFT,
          revision: expectedRevision,
          version: draft.version.getValue(),
          title: draft.title,
          content: draft.content,
          contentFormat: draft.contentFormat,
          contentSha256: draft.contentSha256,
          changeNotes: draft.changeNotes,
        },
        data: {
          status: PrivacyPolicyStatus.ACTIVE,
          publishedById: draft.publishedById,
          publishedAt: exactPublishedAt,
          updatedAt: new Date(exactPublishedAt.getTime()),
        },
      });

      if (result.count === 1) {
        return;
      }

      const existing = await txContext.client.privacyPolicy.findUnique({
        where: { id: draft.id },
        select: {
          id: true,
          status: true,
          revision: true,
        },
      });
      if (!existing) {
        throw new EntityNotFoundException('PrivacyPolicy', draft.id);
      }
      if (existing.status !== PrivacyPolicyStatus.DRAFT) {
        throw new InvalidPrivacyPolicyTransitionException(
          `Cannot activate privacy policy "${draft.id}" from status "${existing.status}".`,
        );
      }
      if (existing.revision !== expectedRevision) {
        throw new PrivacyPolicyRevisionConflictException(
          `Privacy policy "${draft.id}" expected revision ${expectedRevision}, found ${existing.revision}.`,
        );
      }
      throw new InvalidPrivacyPolicyTransitionException(
        'Reviewed draft fields do not match persisted draft during activation.',
      );
    } catch (error) {
      throw mapPrivacyPolicyDatabaseError(error, {
        version: draft.version.getValue(),
      });
    }
  }

  public async findConsentSummaries(
    params: ListPrivacyPolicyConsentsFilter,
    tx?: ITransactionContext,
  ): Promise<PaginatedResult<PrivacyPolicyConsentSummary>> {
    assertSafeUuid(params.policyId, 'policyId');
    assertSafePagination(params.skip, params.take);
    const client = resolvePrismaClient(this.prisma, tx);

    // Strictly filter by exact non-null privacy_policy_id FK; legacy NULL rows are never inferred.
    const where: Prisma.JobApplicationWhereInput = {
      privacyPolicyId: params.policyId,
    };

    try {
      const [totalCount, rows] = await Promise.all([
        client.jobApplication.count({ where }),
        client.jobApplication.findMany({
          where,
          select: {
            id: true,
            applicationNumber: true,
            privacyConsentAt: true,
            privacyPolicyVersion: true,
          },
          orderBy: [{ privacyConsentAt: 'desc' }, { id: 'desc' }],
          skip: params.skip,
          take: params.take,
        }),
      ]);

      return {
        items: rows.map(toPrivacyPolicyConsentSummary),
        totalCount,
      };
    } catch (error) {
      throw mapPrivacyPolicyDatabaseError(error);
    }
  }

  private async classifyDraftMutationConflict(
    id: string,
    expectedRevision: number,
    txContext: PrismaTransactionContext,
  ): Promise<never> {
    const existing = await txContext.client.privacyPolicy.findUnique({
      where: { id },
      select: { id: true, status: true, revision: true },
    });
    if (!existing) {
      throw new EntityNotFoundException('PrivacyPolicy', id);
    }
    if (existing.status !== PrivacyPolicyStatus.DRAFT) {
      throw new PublishedPolicyImmutableException(
        `Privacy policy "${id}" is in status "${existing.status}" and cannot be modified or deleted.`,
      );
    }
    throw new PrivacyPolicyRevisionConflictException(
      `Privacy policy "${id}" expected revision ${expectedRevision}, found ${existing.revision}.`,
    );
  }
}
