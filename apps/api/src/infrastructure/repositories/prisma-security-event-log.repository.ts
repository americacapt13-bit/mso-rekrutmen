import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  ISecurityEventLogRepository,
  ITransactionContext,
  SecurityEventLogEntry,
} from '../../application/ports';
import {
  mapPrismaDatabaseError,
  PrismaService,
  resolvePrismaClient,
} from '../database';

function toNullableJsonInput(
  value: unknown,
): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return Prisma.JsonNull;
  }
  return value as Prisma.InputJsonValue;
}

@Injectable()
export class PrismaSecurityEventLogRepository
  implements ISecurityEventLogRepository
{
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  public async append(
    event: SecurityEventLogEntry,
    tx?: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      await client.securityEventLog.create({
        data: {
          userId: event.userId,
          eventType: event.eventType,
          severity: event.severity,
          ipAddress: event.ipAddress ?? null,
          userAgent: event.userAgent ?? null,
          metadata: toNullableJsonInput(event.metadata),
        },
      });
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }
}
