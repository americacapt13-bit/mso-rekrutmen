import "reflect-metadata";
import { after, before, describe, it } from "node:test";
import assert from "node:assert";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import { AppModule } from "../../src/app.module";
import { UserStatus } from "@prisma/client";
import {
  DuplicateResourceException,
  IJobVacancyRepository,
  IUnitOfWork,
} from "../../src/application/ports";
import { JobVacancy, VacancySlug } from "../../src/modules/vacancy/domain";
import { PrismaService } from "../../src/infrastructure/database";
import {
  JOB_VACANCY_REPOSITORY_PORT,
  UNIT_OF_WORK_PORT,
} from "../../src/infrastructure/di/port.tokens";
import { PrismaJobVacancyRepository } from "../../src/infrastructure/repositories";
import {
  createDeferred,
  createDisposablePostgresSchema,
  DisposablePostgresSchema,
  withTimeout,
} from "../integration/postgres-test-harness";

async function waitForRowLockContention(
  prisma: PrismaService,
  maxAttempts = 50,
  intervalMs = 20,
): Promise<boolean> {
  for (let i = 0; i < maxAttempts; i++) {
    const rows = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
      SELECT COUNT(*) AS cnt
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND wait_event_type = 'Lock'
        AND wait_event IN ('transactionid', 'tuple')
    `;
    if (Number(rows[0]?.cnt ?? 0) > 0) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return false;
}

describe("Stage 4A.5 — PrismaJobVacancyRepository PostgreSQL Integration", () => {
  const runId = `IT4A5_${randomUUID().replace(/-/g, "").slice(0, 8).toLowerCase()}`;
  const vacancyIds = new Set<string>();
  const departmentIds = new Set<string>();
  const userIds = new Set<string>();
  const envKeys = [
    "DATABASE_URL",
    "NODE_ENV",
    "JWT_PRIVATE_KEY",
    "JWT_PUBLIC_KEY",
    "JWT_KEY_ID",
    "JWT_ISSUER",
    "JWT_AUDIENCE",
    "CORS_ORIGIN",
  ] as const;
  const prevEnv: Record<string, string | undefined> = {};

  let disposableSchema: DisposablePostgresSchema | null = null;
  let prisma: PrismaService;
  let uow: IUnitOfWork;
  let repo: IJobVacancyRepository;
  let closeModule: () => Promise<void>;
  let userId: string;
  let departmentId: string;

  async function createFixtureDepartment(isActive = true): Promise<string> {
    const id = randomUUID();
    departmentIds.add(id);
    await prisma.department.create({
      data: {
        id,
        name: `Stage 4A.5 ${runId} Department`,
        code: `T${runId.slice(-6).toUpperCase()}${randomUUID().slice(0, 4).toUpperCase()}`,
        isActive,
      },
    });
    return id;
  }

  async function makeVacancy(
    overrides: {
      id?: string;
      slug?: string;
      status?: "DRAFT" | "PUBLISHED" | "CLOSED" | "ARCHIVED";
      publishedAt?: Date | null;
      closingAt?: Date | null;
      closedAt?: Date | null;
      closedById?: string | null;
      departmentId?: string;
      title?: string;
    } = {},
  ): Promise<JobVacancy> {
    const id = overrides.id ?? randomUUID();
    vacancyIds.add(id);
    return new JobVacancy({
      id,
      departmentId: overrides.departmentId ?? departmentId,
      title: overrides.title ?? `Vacancy ${id.slice(0, 6)}`,
      slug: VacancySlug.create(overrides.slug ?? `vacancy-${id.slice(0, 8)}`),
      description: "Integration test description",
      requirements: "Integration test requirements",
      employmentType: "FULL_TIME",
      workLocation: "Purwokerto",
      quota: 3,
      status: overrides.status ?? "DRAFT",
      publishedAt: overrides.publishedAt ?? null,
      closingAt: overrides.closingAt ?? null,
      closedAt: overrides.closedAt ?? null,
      closedById: overrides.closedById ?? null,
      createdById: userId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }

  before(async () => {
    for (const key of envKeys) prevEnv[key] = process.env[key];
    const pair = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    disposableSchema = await createDisposablePostgresSchema("stage4a5_it");
    process.env.DATABASE_URL = disposableSchema.databaseUrl;
    process.env.NODE_ENV = "test";
    process.env.JWT_PRIVATE_KEY = pair.privateKey;
    process.env.JWT_PUBLIC_KEY = pair.publicKey;
    process.env.JWT_KEY_ID = `kid-${runId}`;
    process.env.JWT_ISSUER = "rms-api";
    process.env.JWT_AUDIENCE = "rms-web";
    process.env.CORS_ORIGIN = "http://localhost:3000";

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    prisma = moduleRef.get(PrismaService);
    uow = moduleRef.get<IUnitOfWork>(UNIT_OF_WORK_PORT);
    repo = moduleRef.get<IJobVacancyRepository>(JOB_VACANCY_REPOSITORY_PORT);
    closeModule = () => moduleRef.close();

    await disposableSchema.verifyClientIsolation(prisma);
    assert.strictEqual(repo instanceof PrismaJobVacancyRepository, true);

    userId = randomUUID();
    userIds.add(userId);
    await prisma.user.create({
      data: {
        id: userId,
        email: `${runId.toLowerCase()}@mso-test.local`,
        username: `it_${runId.toLowerCase()}`,
        name: `Stage 4A.5 ${runId}`,
        status: UserStatus.ACTIVE,
      },
    });
    departmentId = await createFixtureDepartment(true);
  });

  after(async () => {
    try {
      if (prisma) {
        const ids = [...vacancyIds];
        if (ids.length)
          await prisma.jobVacancy.deleteMany({ where: { id: { in: ids } } });
        const depts = [...departmentIds];
        if (depts.length)
          await prisma.department.deleteMany({ where: { id: { in: depts } } });
        const users = [...userIds];
        if (users.length)
          await prisma.user.deleteMany({ where: { id: { in: users } } });
      }
    } finally {
      if (closeModule) await closeModule();
      if (disposableSchema) await disposableSchema.drop();
      for (const key of envKeys) {
        if (prevEnv[key] === undefined) delete process.env[key];
        else process.env[key] = prevEnv[key];
      }
    }
  });

  it("persists and maps the complete aggregate; supports findById and findBySlug", async () => {
    const vacancy = await makeVacancy({ slug: `stage-${runId.slice(-8)}` });
    await repo.save(vacancy);

    const byId = await repo.findById(vacancy.id);
    const bySlug = await repo.findBySlug(vacancy.slug.getValue());

    assert.ok(byId);
    assert.ok(bySlug);
    assert.strictEqual(byId?.slug.getValue(), vacancy.slug.getValue());
    assert.strictEqual(byId?.employmentType, "FULL_TIME");
    assert.strictEqual(byId?.workLocation, "Purwokerto");
    assert.strictEqual(byId?.quota, 3);
    assert.strictEqual(byId?.status, "DRAFT");
    assert.strictEqual(byId?.closedAt, null);
    assert.strictEqual(byId?.closedById, null);
    assert.strictEqual(bySlug?.id, vacancy.id);
    assert.strictEqual(await repo.findById(randomUUID()), null);
    assert.strictEqual(await repo.findBySlug(`missing-${runId}`), null);
  });

  it("maps only the unique slug P2002 violation to DUPLICATE_VACANCY_SLUG", async () => {
    const first = await makeVacancy({ slug: `duplicate-${runId.slice(-8)}` });
    const second = await makeVacancy({ slug: `duplicate-${runId.slice(-8)}` });
    await repo.save(first);
    await assert.rejects(
      () => repo.save(second),
      (error: unknown) =>
        error instanceof DuplicateResourceException &&
        error.code === "DUPLICATE_VACANCY_SLUG",
    );
  });

  it("supports internal filters, pagination and deterministic ordering", async () => {
    const a = await makeVacancy({
      slug: `internal-a-${runId.slice(-8)}`,
      title: `Internal Search ${runId} Alpha`,
    });
    const b = await makeVacancy({
      slug: `internal-b-${runId.slice(-8)}`,
      title: `Internal Search ${runId} Beta`,
    });
    await repo.save(a);
    await repo.save(b);

    const result = await repo.findInternalVacancies({
      skip: 0,
      take: 10,
      status: "DRAFT",
      departmentId,
      employmentType: "FULL_TIME",
      search: runId,
    });
    assert.ok(result.totalCount >= 2);
    assert.ok(result.items.some((item) => item.id === a.id));
    assert.ok(result.items.some((item) => item.id === b.id));
    assert.deepStrictEqual(
      result.items.map((item) => item.createdAt.getTime()),
      [...result.items]
        .map((item) => item.createdAt.getTime())
        .sort((x, y) => y - x),
    );
  });

  it("applies public visibility and exclusive deadline rules without filtering inactive departments", async () => {
    const now = new Date();
    const inactiveDepartmentId = await createFixtureDepartment(false);
    const open = await makeVacancy({
      slug: `public-open-${runId.slice(-8)}`,
      status: "PUBLISHED",
      publishedAt: new Date(now.getTime() - 60_000),
      closingAt: new Date(now.getTime() + 60_000),
      departmentId: inactiveDepartmentId,
      title: `Public Search ${runId}`,
    });
    const future = await makeVacancy({
      slug: `public-future-${runId.slice(-8)}`,
      status: "PUBLISHED",
      publishedAt: new Date(now.getTime() + 60_000),
    });
    const atDeadline = await makeVacancy({
      slug: `public-deadline-${runId.slice(-8)}`,
      status: "PUBLISHED",
      publishedAt: new Date(now.getTime() - 60_000),
      closingAt: now,
    });
    await repo.save(open);
    await repo.save(future);
    await repo.save(atDeadline);

    const result = await repo.findPublicOpenVacancies({
      skip: 0,
      take: 100,
      now,
      search: runId,
    });
    const ids = result.items.map((item) => item.id);
    assert.ok(
      ids.includes(open.id),
      "Published vacancy in inactive department remains public",
    );
    assert.ok(!ids.includes(future.id), "Future publishedAt must be excluded");
    assert.ok(
      !ids.includes(atDeadline.id),
      "Deadline equal to now is expired (exclusive)",
    );
  });

  it("acquires FOR UPDATE and FOR SHARE row locks inside the supplied unit of work", async () => {
    const vacancy = await makeVacancy({ slug: `locking-${runId.slice(-8)}` });
    await repo.save(vacancy);

    await uow.execute(async (tx) => {
      const locked = await repo.findByIdForUpdate(vacancy.id, tx);
      assert.strictEqual(locked?.id, vacancy.id);
    });
    await uow.execute(async (tx) => {
      const locked = await repo.findByIdForShare(vacancy.id, tx);
      assert.strictEqual(locked?.id, vacancy.id);
    });

    // Prove PostgreSQL row-lock contention: FOR SHARE blocks a concurrent FOR UPDATE.
    const acquired = createDeferred<void>();
    const release = createDeferred<void>();
    const txA = uow.execute(async (tx) => {
      await repo.findByIdForShare(vacancy.id, tx);
      acquired.resolve();
      await release.promise;
    });
    await withTimeout(acquired.promise, 5000, "FOR SHARE acquisition");

    const txB = uow.execute(async (tx) => {
      await repo.findByIdForUpdate(vacancy.id, tx);
    });
    const contended = await waitForRowLockContention(prisma);
    release.resolve();
    await withTimeout(
      Promise.all([txA, txB]),
      5000,
      "row-lock contention release",
    );
    assert.strictEqual(
      contended,
      true,
      "FOR UPDATE must wait while FOR SHARE is held",
    );
  });

  it("rolls back repository writes when the surrounding transaction fails", async () => {
    const vacancy = await makeVacancy({ slug: `rollback-${runId.slice(-8)}` });
    await assert.rejects(
      () =>
        uow.execute(async (tx) => {
          await repo.save(vacancy, tx);
          throw new Error("Force transaction rollback");
        }),
      /Force transaction rollback/,
    );
    assert.strictEqual(await repo.findById(vacancy.id), null);
  });
});
