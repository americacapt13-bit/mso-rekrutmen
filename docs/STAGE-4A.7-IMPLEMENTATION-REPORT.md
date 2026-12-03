# Stage 4A.7 — Vacancy HTTP Presentation

Implemented and verified on 2 December 2026.

## Stage 4A.5 PostgreSQL verification

All six PrismaJobVacancyRepository integration tests passed against the guarded
local PostgreSQL target. PostgreSQL was running. The earlier connection failure
occurred within the sandbox, and verification succeeded with approved local
network access.

Coverage includes aggregate mapping, duplicate slug handling, internal filters,
public visibility, exclusive deadlines, row locks and transaction rollback.

## Architecture audit reconciliation

The port inventory now includes the user credential repository port. The
application inventory includes the authentication, user management, department
and vacancy files introduced since its original baseline. The domain count
matches the current 45 files. File completeness and AST dependency checks pass.

## HTTP implementation

- Seven internal routes support listing, detail, create, update, publish, close
  and archive under /api/v1/vacancies with canonical permissions.
- Two public routes expose listing and slug detail under /api/v1/public/vacancies.
- Strict Zod schemas validate bodies, identifiers, filters and pagination.
- ISO timestamps become Date values before application use cases execute.
- VacancyModule registers and exports all nine use cases through existing ports.
- Internal routes apply no-store middleware before guards and validation.
- Controllers use the shared response envelope and existing exception filter.

## Verification

- PostgreSQL repository integration suite passed 6 of 6 tests.
- Application, domain and HTTP regression suite passed 289 of 289 tests.
- TypeScript typecheck passed.
- ESLint passed using --resolve-plugins-relative-to ../../packages/eslint-config.
  This resolves the existing workspace plugin dependency.
- Nest build passed.
- Git whitespace validation passed.

The HTTP tests cover route dispatch, actor propagation, permission rejection,
request validation, publication timestamp parsing, error status mapping and
no-store headers. Dependency injection tests resolve all nine application providers.

## Next stage

Stage 4A.8 is PostgreSQL HTTP E2E for the complete Department and Vacancy flow,
including concurrency and fixture cleanup verification. The completed verification
is recorded in [the Stage 4A.8 report](STAGE-4A.8-POSTGRESQL-HTTP-E2E-REPORT.md).
