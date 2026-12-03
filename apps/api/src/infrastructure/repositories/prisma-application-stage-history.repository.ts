import { Inject, Injectable } from '@nestjs/common';
import { ApplicationStageHistory as PrismaStageHistoryRecord } from '@prisma/client';
import {
  IApplicationStageHistoryRepository,
  ITransactionContext,
} from '../../application/ports';
import {
  ApplicationStageHistory,
  ApplicationStatus,
} from '../../modules/application/domain';
import {
  mapPrismaDatabaseError,
  PrismaService,
  resolvePrismaClient,
} from '../database';

@Injectable()
export class PrismaApplicationStageHistoryRepository
  implements IApplicationStageHistoryRepository
{
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  public async append(
    history: ApplicationStageHistory,
    tx: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      await client.applicationStageHistory.create({
        data: {
          id: history.id,
          applicationId: history.applicationId,
          fromStatus: history.fromStatus,
          toStatus: history.toStatus,
          changedById: history.changedById,
          reason: history.reason,
          createdAt: history.createdAt,
        },
      });
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByApplicationId(
    applicationId: string,
    tx?: ITransactionContext,
  ): Promise<ApplicationStageHistory[]> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      const rows = await client.applicationStageHistory.findMany({
        where: { applicationId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      return rows.map((row) => this.toDomain(row));
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  private toDomain(row: PrismaStageHistoryRecord): ApplicationStageHistory {
    return new ApplicationStageHistory({
      id: row.id,
      applicationId: row.applicationId,
      fromStatus: row.fromStatus as ApplicationStatus | null,
      toStatus: row.toStatus as ApplicationStatus,
      changedById: row.changedById,
      reason: row.reason,
      createdAt: row.createdAt,
    });
  }
}
