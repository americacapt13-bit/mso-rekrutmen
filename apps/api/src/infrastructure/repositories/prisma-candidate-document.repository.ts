import { Inject, Injectable } from '@nestjs/common';
import {
  CandidateDocument as PrismaCandidateDocumentRecord,
  Prisma,
} from '@prisma/client';
import {
  CandidateDocumentRecord,
  CreateCandidateDocumentInput,
  DocumentScanStatus,
  DuplicateResourceException,
  ICandidateDocumentSubmissionRepository,
  ITransactionContext,
} from '../../application/ports';
import {
  mapPrismaDatabaseError,
  PrismaService,
  resolvePrismaClient,
} from '../database';

function isStorageKeyUniqueViolation(
  error: Prisma.PrismaClientKnownRequestError,
): boolean {
  if (error.code !== 'P2002') return false;

  const target = (error.meta as Record<string, unknown> | undefined)?.target;
  if (Array.isArray(target)) {
    return (
      target.length === 1 &&
      typeof target[0] === 'string' &&
      (target[0] === 'storage_key' ||
        target[0] === 'storageKey' ||
        target[0].includes('candidate_documents_storage_key_key'))
    );
  }
  if (typeof target === 'string') {
    return (
      target === 'storage_key' ||
      target === 'storageKey' ||
      target.includes('candidate_documents_storage_key_key')
    );
  }
  return false;
}

@Injectable()
export class PrismaCandidateDocumentRepository
  implements ICandidateDocumentSubmissionRepository
{
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  public async create(
    doc: CreateCandidateDocumentInput,
    tx?: ITransactionContext,
  ): Promise<string> {
    const client = resolvePrismaClient(this.prisma, tx);

    try {
      const created = await client.candidateDocument.create({
        data: {
          candidateId: doc.candidateId,
          applicationId: doc.applicationId,
          documentType: doc.documentType,
          originalFilename: doc.originalFilename,
          storageKey: doc.storageKey,
          mimeType: doc.mimeType,
          sizeBytes: doc.sizeBytes,
          checksumSha256: doc.checksumSha256,
          scanStatus: doc.scanStatus,
        },
        select: { id: true },
      });
      return created.id;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        isStorageKeyUniqueViolation(error)
      ) {
        throw new DuplicateResourceException(
          'DUPLICATE_DOCUMENT_STORAGE_KEY',
          'A candidate document with the same storage key already exists.',
        );
      }
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findById(
    id: string,
    tx?: ITransactionContext,
  ): Promise<CandidateDocumentRecord | null> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const row = await client.candidateDocument.findUnique({ where: { id } });
      return row ? this.toRecord(row) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByApplicationId(
    applicationId: string,
    tx?: ITransactionContext,
  ): Promise<CandidateDocumentRecord[]> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const rows = await client.candidateDocument.findMany({
        where: { applicationId },
        orderBy: [{ uploadedAt: 'asc' }, { id: 'asc' }],
      });
      return rows.map((row) => this.toRecord(row));
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async existsByStorageKey(
    storageKey: string,
    tx?: ITransactionContext,
  ): Promise<boolean> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const row = await client.candidateDocument.findUnique({
        where: { storageKey },
        select: { id: true },
      });
      return row !== null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  private toRecord(
    row: PrismaCandidateDocumentRecord,
  ): CandidateDocumentRecord {
    return {
      id: row.id,
      candidateId: row.candidateId,
      applicationId: row.applicationId,
      documentType: row.documentType,
      originalFilename: row.originalFilename,
      storageKey: row.storageKey,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      checksumSha256: row.checksumSha256,
      scanStatus: row.scanStatus as DocumentScanStatus,
      leaseOwner: row.leaseOwner,
      leaseToken: row.leaseToken,
      leaseExpiresAt: row.leaseExpiresAt,
      retryCount: row.retryCount,
      nextRetryAt: row.nextRetryAt,
      failureCode: row.failureCode,
      uploadedAt: row.uploadedAt,
    };
  }
}
