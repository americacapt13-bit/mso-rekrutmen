import { Inject, Injectable } from '@nestjs/common';
import { ITransactionContext } from '../../application/ports';
import {
  ActivePrivacyPolicyRef,
  IActivePrivacyPolicyProvider,
} from '../../modules/application/application';
import {
  InvalidPrivacyPolicyTransitionException,
  PrivacyPolicyStatus,
} from '../../modules/privacy-policy/domain';
import {
  InvalidTransactionContextException,
  PrismaService,
  PrismaTransactionContext,
  acquirePrivacyPolicyStreamSharedLock,
  mapPrismaDatabaseError,
} from '../database';

/**
 * Database-backed asynchronous provider for the currently ACTIVE Privacy Policy
 * (`Stage 4B.6A.4`, `PO-4B.6A-08`, `PO-4B.6A-10`).
 *
 * - Never falls back to environment variables and never caches in process memory.
 * - `getActivePolicy()` performs an unlocked minimal projection (`id`, `version`).
 * - `getActivePolicyForSubmission(tx)` acquires the transaction-scoped shared 64-bit
 *   policy-stream advisory lock (`PRIVACY_POLICY_STREAM_LOCK_KEY`) with bounded 5000ms
 *   `lock_timeout`, then performs a fresh read inside `tx`.
 * - Registered under its own token (`ACTIVE_PRIVACY_POLICY_PROVIDER_PORT`); does NOT
 *   replace `EnvPrivacyPolicyProvider` until Stage 4B.6A.5 cutover.
 */
@Injectable()
export class PrismaActivePrivacyPolicyProvider
  implements IActivePrivacyPolicyProvider
{
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  public async getActivePolicy(): Promise<ActivePrivacyPolicyRef | null> {
    try {
      const rows = await this.prisma.privacyPolicy.findMany({
        where: { status: PrivacyPolicyStatus.ACTIVE },
        select: {
          id: true,
          version: true,
        },
        take: 2,
      });
      return this.toSingleActiveRef(rows);
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async getActivePolicyForSubmission(
    tx: ITransactionContext,
  ): Promise<ActivePrivacyPolicyRef | null> {
    if (!(tx instanceof PrismaTransactionContext)) {
      throw new InvalidTransactionContextException(
        'getActivePolicyForSubmission requires a valid active PrismaTransactionContext.',
      );
    }

    // 1. Acquire shared 64-bit policy-stream advisory lock (5000ms transaction-local timeout)
    await acquirePrivacyPolicyStreamSharedLock(tx);

    // 2. Separate SQL statement: fresh authoritative read of ACTIVE policy inside the same tx
    try {
      const rows = await tx.client.privacyPolicy.findMany({
        where: { status: PrivacyPolicyStatus.ACTIVE },
        select: {
          id: true,
          version: true,
        },
        take: 2,
      });
      return this.toSingleActiveRef(rows);
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  private toSingleActiveRef(
    rows: ReadonlyArray<{ readonly id: string; readonly version: string }>,
  ): ActivePrivacyPolicyRef | null {
    if (rows.length === 0) {
      return null;
    }
    if (rows.length > 1) {
      throw new InvalidPrivacyPolicyTransitionException(
        'Database integrity violation: multiple ACTIVE privacy policies detected.',
      );
    }
    return {
      id: rows[0]!.id,
      version: rows[0]!.version,
    };
  }
}
