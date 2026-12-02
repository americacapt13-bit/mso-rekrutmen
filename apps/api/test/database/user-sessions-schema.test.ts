import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma, PrismaClient, UserStatus } from '@prisma/client';

const PERMITTED_LOCAL_ADDRS = new Set([
  '127.0.0.1/32',
  '127.0.0.1',
  '::1/128',
  '::1',
]);

function sha256Hex(seed: string): string {
  return createHash('sha256').update(seed).digest('hex');
}

function assertPgCheckViolation(error: unknown, expectedConstraint: string): void {
  const err = error as {
    code?: string;
    meta?: { code?: string; message?: string };
    message?: string;
  };
  const msg = `${err?.message ?? ''} ${err?.meta?.message ?? ''}`;
  const isCheckCode =
    err?.meta?.code === '23514' ||
    err?.code === '23514' ||
    msg.includes('23514') ||
    msg.includes('violates check constraint');
  assert.strictEqual(
    isCheckCode,
    true,
    `Expected PostgreSQL CHECK violation (23514) for ${expectedConstraint}, got: ${msg}`,
  );
  assert.ok(
    msg.includes(expectedConstraint),
    `Expected constraint "${expectedConstraint}" in error message, got: ${msg}`,
  );
}

describe('Stage 3C.2-A — user_sessions Schema, Constraints & Indexes Verification', () => {
  const prisma = new PrismaClient();
  const createdUserIds: string[] = [];
  const createdSessionIds: string[] = [];

  before(async () => {
    await prisma.$connect();

    // COR-04: Fail-closed target database identity verification
    const rawUrl = process.env.DATABASE_URL;
    assert.ok(rawUrl, 'DATABASE_URL must be defined.');
    const parsed = new URL(rawUrl);
    assert.strictEqual(parsed.hostname, 'localhost');
    assert.strictEqual(Number(parsed.port || 5432), 5432);
    assert.strictEqual(parsed.pathname.replace('/', ''), 'mso_recruitment');
    assert.strictEqual(parsed.searchParams.get('schema') || 'public', 'public');

    const rows = await prisma.$queryRaw<
      Array<{ db: string; schema: string; addr: string | null; port: number | null }>
    >`
      SELECT
        current_database() AS db,
        current_schema() AS schema,
        inet_server_addr()::text AS addr,
        inet_server_port() AS port
    `;
    const identity = rows[0];
    assert.ok(identity);
    assert.strictEqual(identity.db, 'mso_recruitment');
    assert.strictEqual(identity.schema, 'public');
    assert.ok(identity.addr && PERMITTED_LOCAL_ADDRS.has(identity.addr));
    assert.strictEqual(identity.port, 5432);
  });

  after(async () => {
    try {
      if (createdSessionIds.length > 0) {
        await prisma.userSession.deleteMany({
          where: { id: { in: createdSessionIds } },
        });
      }
      if (createdUserIds.length > 0) {
        await prisma.user.deleteMany({
          where: { id: { in: createdUserIds } },
        });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  it('should have user_sessions table with all 12 expected columns', async () => {
    const columns = await prisma.$queryRaw<Array<{ column_name: string }>>`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'user_sessions'
      ORDER BY ordinal_position
    `;
    const names = columns.map((c) => c.column_name);
    const expected = [
      'id',
      'user_id',
      'token_family_id',
      'refresh_token_hash',
      'user_agent',
      'ip_address',
      'expires_at',
      'absolute_expires_at',
      'revoked_at',
      'revoke_reason',
      'last_used_at',
      'created_at',
    ];
    assert.deepStrictEqual(names, expected);
  });

  it('should have all 7 index/constraint entries (1 PK, 1 UNIQUE, 5 secondary including partial revoked index)', async () => {
    const indexes = await prisma.$queryRaw<
      Array<{ indexname: string; indexdef: string }>
    >`
      SELECT indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'user_sessions'
      ORDER BY indexname
    `;
    const indexMap = new Map(indexes.map((i) => [i.indexname, i.indexdef]));

    const expectedIndexes = [
      'user_sessions_pkey',
      'user_sessions_refresh_token_hash_key',
      'user_sessions_user_id_revoked_at_idx',
      'user_sessions_token_family_id_revoked_at_idx',
      'user_sessions_expires_at_idx',
      'user_sessions_absolute_expires_at_idx',
      'user_sessions_revoked_at_idx',
    ];

    assert.strictEqual(indexes.length, 7);
    for (const idx of expectedIndexes) {
      assert.ok(indexMap.has(idx), `Missing expected index: ${idx}`);
    }

    const revokedIdxDef = indexMap.get('user_sessions_revoked_at_idx') ?? '';
    assert.ok(
      revokedIdxDef.includes('WHERE (revoked_at IS NOT NULL)'),
      `Expected partial index predicate on user_sessions_revoked_at_idx, got: ${revokedIdxDef}`,
    );
  });

  it('should have 1 FK (ON DELETE CASCADE) and all 4 CHECK constraints in pg_constraint', async () => {
    const constraints = await prisma.$queryRaw<
      Array<{ conname: string; contype: string; confdeltype: string }>
    >`
      SELECT conname, contype::text AS contype, confdeltype::text AS confdeltype
      FROM pg_constraint
      WHERE conrelid = 'public.user_sessions'::regclass
      ORDER BY conname
    `;

    const fk = constraints.find((c) => c.conname === 'user_sessions_user_id_fkey');
    assert.ok(fk, 'Missing FK user_sessions_user_id_fkey');
    assert.strictEqual(fk.contype, 'f');
    assert.strictEqual(fk.confdeltype, 'c', 'FK must use ON DELETE CASCADE');

    const checkNames = constraints
      .filter((c) => c.contype === 'c')
      .map((c) => c.conname)
      .sort();

    assert.deepStrictEqual(checkNames, [
      'chk_user_sessions_expiry_bounds',
      'chk_user_sessions_revocation_pair',
      'chk_user_sessions_revoke_reason',
      'chk_user_sessions_token_hash_sha256',
    ]);
  });

  it('should enforce FK, UNIQUE refresh_token_hash, and all 4 CHECK constraints on real writes', async () => {
    const userId = randomUUID();
    createdUserIds.push(userId);
    await prisma.user.create({
      data: {
        id: userId,
        email: `schema-session-${userId}@rms.test`,
        name: 'Session Schema Test User',
        status: UserStatus.ACTIVE,
      },
    });

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);
    const absoluteExpiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    const validHash = sha256Hex(`valid-${userId}`);
    const sessionId = randomUUID();
    createdSessionIds.push(sessionId);

    // 1. Valid active session succeeds
    const created = await prisma.userSession.create({
      data: {
        id: sessionId,
        userId,
        tokenFamilyId: randomUUID(),
        refreshTokenHash: validHash,
        ipAddress: '127.0.0.1',
        userAgent: 'Stage-3C.2-A-Schema-Test',
        expiresAt,
        absoluteExpiresAt,
        lastUsedAt: now,
        createdAt: now,
      },
    });
    assert.strictEqual(created.id, sessionId);

    // 2. Duplicate refresh_token_hash rejected with P2002
    await assert.rejects(
      () =>
        prisma.userSession.create({
          data: {
            id: randomUUID(),
            userId,
            tokenFamilyId: randomUUID(),
            refreshTokenHash: validHash,
            expiresAt,
            absoluteExpiresAt,
            lastUsedAt: now,
            createdAt: now,
          },
        }),
      (err: unknown) =>
        err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002',
    );

    // 3. FK violation on non-existent user_id rejected with P2003
    await assert.rejects(
      () =>
        prisma.userSession.create({
          data: {
            id: randomUUID(),
            userId: randomUUID(),
            tokenFamilyId: randomUUID(),
            refreshTokenHash: sha256Hex(`fk-fail-${userId}`),
            expiresAt,
            absoluteExpiresAt,
            lastUsedAt: now,
            createdAt: now,
          },
        }),
      (err: unknown) =>
        err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2003',
    );

    // 4. CHECK: chk_user_sessions_token_hash_sha256 (non-64-hex rejected)
    await assert.rejects(
      () =>
        prisma.userSession.create({
          data: {
            id: randomUUID(),
            userId,
            tokenFamilyId: randomUUID(),
            refreshTokenHash: 'NOT-A-VALID-SHA256-HEX',
            expiresAt,
            absoluteExpiresAt,
            lastUsedAt: now,
            createdAt: now,
          },
        }),
      (err: unknown) => {
        assertPgCheckViolation(err, 'chk_user_sessions_token_hash_sha256');
        return true;
      },
    );

    // 5. CHECK: chk_user_sessions_expiry_bounds (expires_at > absolute_expires_at rejected)
    await assert.rejects(
      () =>
        prisma.userSession.create({
          data: {
            id: randomUUID(),
            userId,
            tokenFamilyId: randomUUID(),
            refreshTokenHash: sha256Hex(`bounds-fail-${userId}`),
            expiresAt: new Date(absoluteExpiresAt.getTime() + 1000),
            absoluteExpiresAt,
            lastUsedAt: now,
            createdAt: now,
          },
        }),
      (err: unknown) => {
        assertPgCheckViolation(err, 'chk_user_sessions_expiry_bounds');
        return true;
      },
    );

    // 6. CHECK: chk_user_sessions_revocation_pair (revoked_at set without revoke_reason rejected)
    await assert.rejects(
      () =>
        prisma.userSession.create({
          data: {
            id: randomUUID(),
            userId,
            tokenFamilyId: randomUUID(),
            refreshTokenHash: sha256Hex(`pair-fail-${userId}`),
            expiresAt,
            absoluteExpiresAt,
            revokedAt: now,
            revokeReason: null,
            lastUsedAt: now,
            createdAt: now,
          },
        }),
      (err: unknown) => {
        assertPgCheckViolation(err, 'chk_user_sessions_revocation_pair');
        return true;
      },
    );

    // 7. CHECK: chk_user_sessions_revoke_reason (unknown reason rejected)
    await assert.rejects(
      () =>
        prisma.userSession.create({
          data: {
            id: randomUUID(),
            userId,
            tokenFamilyId: randomUUID(),
            refreshTokenHash: sha256Hex(`reason-fail-${userId}`),
            expiresAt,
            absoluteExpiresAt,
            revokedAt: now,
            revokeReason: 'UNKNOWN_REASON',
            lastUsedAt: now,
            createdAt: now,
          },
        }),
      (err: unknown) => {
        assertPgCheckViolation(err, 'chk_user_sessions_revoke_reason');
        return true;
      },
    );

    // 8. Valid revoked session with canonical reason succeeds
    const revokedId = randomUUID();
    createdSessionIds.push(revokedId);
    const revoked = await prisma.userSession.create({
      data: {
        id: revokedId,
        userId,
        tokenFamilyId: randomUUID(),
        refreshTokenHash: sha256Hex(`revoked-valid-${userId}`),
        expiresAt,
        absoluteExpiresAt,
        revokedAt: now,
        revokeReason: 'ROTATED',
        lastUsedAt: now,
        createdAt: now,
      },
    });
    assert.strictEqual(revoked.revokeReason, 'ROTATED');
  });
});
