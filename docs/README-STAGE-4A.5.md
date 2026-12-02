# Stage 4A.5 — Vacancy Infrastructure Adapters

This patch contains the Stage 4A.5 implementation only.

## Files

### New
- `apps/api/src/infrastructure/repositories/prisma-job-vacancy.repository.ts`
- `apps/api/test/infrastructure/prisma-job-vacancy.repository.test.ts`

### Replaced
- `apps/api/src/infrastructure/di/port.tokens.ts`
- `apps/api/src/infrastructure/persistence/persistence.module.ts`
- `apps/api/src/infrastructure/repositories/index.ts`

## Implemented
- `PrismaJobVacancyRepository` implements the existing `IJobVacancyRepository` contract.
- Domain mapping from Prisma rows into `JobVacancy` aggregates.
- `findById`, `findBySlug`, `save`.
- Transaction-scoped PostgreSQL `FOR UPDATE` and `FOR SHARE` reads.
- P2002 slug uniqueness mapping to `DuplicateResourceException('DUPLICATE_VACANCY_SLUG', ...)`.
- Public vacancy query with the exact approved visibility conditions:
  `PUBLISHED`, `publishedAt <= now`, `closedAt IS NULL`, and
  `closingAt IS NULL OR closingAt > now`; no Department-active filter.
- Internal vacancy filters and deterministic ordering.
- DI token and `PersistenceModule` registration/export.
- PostgreSQL integration tests for mapping, slug conflict, internal/public filters,
  exclusive deadline, inactive Department visibility, row-lock contention, and rollback.

## Deliberately not included
- No schema or migration changes.
- No changes to application use cases, HTTP presentation, shared-types, RBAC,
  GlobalExceptionFilter, or other frozen layers.
- No Stage 4A.6, 4A.7, or 4A.8 implementation.
- No Git commit or push.

## Apply
Extract this archive at the repository root and allow the three `Replaced` files
to overwrite their existing counterparts. Review the diff before running tests.

## Verification
The PostgreSQL integration test is intended to run from `apps/api`:

```bash
pnpm exec tsx --test test/infrastructure/prisma-job-vacancy.repository.test.ts
```

The test harness verifies that it is connected to the local `mso_recruitment`
database on `127.0.0.1` or `::1`, port `5432`, before creating fixtures.

**Execution status:** not run in this environment. The uploaded archive does not
include the user's `.env` or a live PostgreSQL instance, so database-backed
verification cannot be claimed here. Do not treat this patch as approved or
production-verified until the test and project typecheck/lint/build pass in the
actual repository.
