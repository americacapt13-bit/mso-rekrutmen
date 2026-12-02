import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  BusinessAuditLogEntry,
  IBusinessAuditLogRepository,
  ITransactionContext,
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
export class PrismaBusinessAuditLogRepository
  implements IBusinessAuditLogRepository
{
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  public async append(
    event: BusinessAuditLogEntry,
    tx?: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    try {
      await client.businessAuditLog.create({
        data: {
          actorId: event.actorId,
          action: event.action,
          resourceType: event.resourceType,
          resourceId: event.resourceId,
          payloadBefore: toNullableJsonInput(event.payloadBefore),
          payloadAfter: toNullableJsonInput(event.payloadAfter),
          ipAddress: event.ipAddress ?? null,
          userAgent: event.userAgent ?? null,
        },
      });
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }
}
