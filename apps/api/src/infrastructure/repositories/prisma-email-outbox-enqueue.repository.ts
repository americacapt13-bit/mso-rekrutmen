import { Inject, Injectable } from '@nestjs/common';
import {
  EnqueueEmailOutboxInput,
  IEmailOutboxEnqueuer,
  ITransactionContext,
} from '../../application/ports';
import {
  assertValidJsonObject,
  mapPrismaDatabaseError,
  PrismaService,
  resolvePrismaClient,
} from '../database';

/**
 * Narrow transactional outbox enqueue adapter for Stage 4B API workflows.
 * Worker polling, leasing, retry scheduling, and SMTP dispatch remain Stage 4F.
 */
@Injectable()
export class PrismaEmailOutboxEnqueueRepository
  implements IEmailOutboxEnqueuer
{
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  public async enqueue(
    email: EnqueueEmailOutboxInput,
    tx: ITransactionContext,
  ): Promise<void> {
    const client = resolvePrismaClient(this.prisma, tx);
    const validatedPayload = assertValidJsonObject(
      email.payload,
      'Email outbox payload',
    );

    try {
      await client.emailOutbox.create({
        data: {
          recipient: email.recipient.trim().toLowerCase(),
          subject: email.subject.trim(),
          template: email.template.trim(),
          payload: validatedPayload,
        },
      });
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }
}
