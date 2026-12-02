# Stage 3B.4 — NestJS DI Wiring Report

**Project**: Recruitment Management System (RMS)  
**Stage**: Phase 1.4-C — Stage 3B.4: NestJS DI Wiring  
**Status**: Complete (Awaiting Project Owner Review)  
**Date**: 2026-11-19

---

## 1. Implementation Summary

Stage 3B.4 integrates the five Prisma Repository Adapters, `PrismaUnitOfWork`, `CryptoIdGenerator` (`IIdGenerator`), and `SystemClockAdapter` (`IClockPort`) into the NestJS Dependency Injection container and wires all 12 approved Stage 2.2 Access Management Application Use Cases without introducing any `@nestjs/common` dependency into the frozen Domain, Core Ports, or Application Use Cases.

Key architectural choices:
- **Runtime Symbol DI Tokens** (`apps/api/src/infrastructure/di/port.tokens.ts`): Uses `Symbol.for(...)` tokens so TypeScript interfaces (`IUnitOfWork`, `IUserRepository`, `IRoleRepository`, `IPermissionRepository`, `IBusinessAuditLogRepository`, `ISecurityEventLogRepository`, `IIdGenerator`, `IClockPort`) can be bound at runtime without modifying Core Ports.
- **Global Persistence Module** (`apps/api/src/infrastructure/persistence/persistence.module.ts`): Marked `@Global()`, registering concrete adapters and binding each `*_PORT` token via `useExisting` so `AppModule` shares a single instance per adapter and a single `PrismaService` instance across `PrismaModule` and `PersistenceModule`.
- **Factory-Based Use Case Providers** (`apps/api/src/modules/access-management/access-management.module.ts`): All 12 Access Management Use Cases are wired using `useFactory` + `inject` with the `*_PORT` tokens, preserving pure TypeScript Application Use Case classes.
- **Explicit `@Inject(PrismaService)` on Infrastructure Constructors**: Added `@Inject(PrismaService)` to `PrismaUnitOfWork` and all 5 `Prisma*Repository` constructors. Under `tsx` (`esbuild`), `design:paramtypes` emitMetadata is omitted, which previously caused `this.prisma` to be `undefined` at runtime in `tsx --test`. Explicit `@Inject(PrismaService)` resolves this consistently across both `tsx` and `tsc`/`nest build`.

---

## 2. Module Graph

```text
AppModule
 ├── PrismaModule (@Global)
 │    └── provides & exports: PrismaService, PrismaUnitOfWork
 ├── PersistenceModule (@Global)
 │    ├── binds UNIT_OF_WORK_PORT -> useExisting: PrismaUnitOfWork
 │    ├── provides & binds 5 Prisma*Repository adapters -> *_PORT
 │    └── provides & binds CryptoIdGenerator -> ID_GENERATOR_PORT, SystemClockAdapter -> CLOCK_PORT
 ├── HealthModule
 └── AccessManagementModule
      └── provides & exports all 12 Stage 2.2 Access Management Use Cases (via useFactory + inject)
```

---

## 3. Providers & DI Tokens Table

| DI Token (`port.tokens.ts`) | Runtime Symbol Key | Concrete Provider | Binding Strategy | Source Module |
| :--- | :--- | :--- | :--- | :--- |
| `UNIT_OF_WORK_PORT` | `Symbol.for('RMS.PORT.IUnitOfWork')` | `PrismaUnitOfWork` | `useExisting: PrismaUnitOfWork` | `PersistenceModule` (via `PrismaModule`) |
| `USER_REPOSITORY_PORT` | `Symbol.for('RMS.PORT.IUserRepository')` | `PrismaUserRepository` | `useExisting: PrismaUserRepository` | `PersistenceModule` |
| `ROLE_REPOSITORY_PORT` | `Symbol.for('RMS.PORT.IRoleRepository')` | `PrismaRoleRepository` | `useExisting: PrismaRoleRepository` | `PersistenceModule` |
| `PERMISSION_REPOSITORY_PORT` | `Symbol.for('RMS.PORT.IPermissionRepository')` | `PrismaPermissionRepository` | `useExisting: PrismaPermissionRepository` | `PersistenceModule` |
| `BUSINESS_AUDIT_LOG_REPOSITORY_PORT` | `Symbol.for('RMS.PORT.IBusinessAuditLogRepository')` | `PrismaBusinessAuditLogRepository` | `useExisting: PrismaBusinessAuditLogRepository` | `PersistenceModule` |
| `SECURITY_EVENT_LOG_REPOSITORY_PORT` | `Symbol.for('RMS.PORT.ISecurityEventLogRepository')` | `PrismaSecurityEventLogRepository` | `useExisting: PrismaSecurityEventLogRepository` | `PersistenceModule` |
| `ID_GENERATOR_PORT` | `Symbol.for('RMS.PORT.IIdGenerator')` | `CryptoIdGenerator` | `useExisting: CryptoIdGenerator` | `PersistenceModule` |
| `CLOCK_PORT` | `Symbol.for('RMS.PORT.IClockPort')` | `SystemClockAdapter` | `useExisting: SystemClockAdapter` | `PersistenceModule` |

---

## 4. 12 Access Management Use Cases Dependency Mapping

Wired in `apps/api/src/modules/access-management/access-management.module.ts`:

| Use Case | Injected Tokens (Exact Constructor Order) |
| :--- | :--- |
| `ListPermissionsUseCase` | `PERMISSION_REPOSITORY_PORT` |
| `GetRoleDetailUseCase` | `ROLE_REPOSITORY_PORT`, `PERMISSION_REPOSITORY_PORT` |
| `ListRolesUseCase` | `ROLE_REPOSITORY_PORT` |
| `CreateCustomRoleUseCase` | `UNIT_OF_WORK_PORT`, `ROLE_REPOSITORY_PORT`, `PERMISSION_REPOSITORY_PORT`, `BUSINESS_AUDIT_LOG_REPOSITORY_PORT`, `ID_GENERATOR_PORT`, `CLOCK_PORT` |
| `UpdateCustomRoleUseCase` | `UNIT_OF_WORK_PORT`, `ROLE_REPOSITORY_PORT`, `PERMISSION_REPOSITORY_PORT`, `BUSINESS_AUDIT_LOG_REPOSITORY_PORT`, `CLOCK_PORT` |
| `DeactivateCustomRoleUseCase` | `UNIT_OF_WORK_PORT`, `ROLE_REPOSITORY_PORT`, `BUSINESS_AUDIT_LOG_REPOSITORY_PORT`, `CLOCK_PORT` |
| `DeleteCustomRoleUseCase` | `UNIT_OF_WORK_PORT`, `ROLE_REPOSITORY_PORT`, `BUSINESS_AUDIT_LOG_REPOSITORY_PORT` |
| `UpdateRolePermissionsUseCase` | `UNIT_OF_WORK_PORT`, `ROLE_REPOSITORY_PORT`, `PERMISSION_REPOSITORY_PORT`, `BUSINESS_AUDIT_LOG_REPOSITORY_PORT`, `CLOCK_PORT` |
| `GetUserRolesUseCase` | `USER_REPOSITORY_PORT`, `ROLE_REPOSITORY_PORT` |
| `GetUserEffectivePermissionsUseCase` | `USER_REPOSITORY_PORT`, `ROLE_REPOSITORY_PORT`, `PERMISSION_REPOSITORY_PORT` |
| `AssignUserRolesUseCase` | `UNIT_OF_WORK_PORT`, `USER_REPOSITORY_PORT`, `ROLE_REPOSITORY_PORT`, `BUSINESS_AUDIT_LOG_REPOSITORY_PORT`, `SECURITY_EVENT_LOG_REPOSITORY_PORT` |
| `RevokeUserRoleUseCase` | `UNIT_OF_WORK_PORT`, `USER_REPOSITORY_PORT`, `ROLE_REPOSITORY_PORT`, `BUSINESS_AUDIT_LOG_REPOSITORY_PORT`, `SECURITY_EVENT_LOG_REPOSITORY_PORT` |

---

## 5. `PrismaService` Singleton Evidence

Verified in `apps/api/test/infrastructure/nestjs-di-wiring.test.ts` using `Test.createTestingModule({ imports: [AppModule] }).overrideProvider(PrismaService).useValue(prismaStub)`:
- `PrismaUnitOfWork` and all 5 concrete repositories (`PrismaUserRepository`, `PrismaRoleRepository`, `PrismaPermissionRepository`, `PrismaBusinessAuditLogRepository`, `PrismaSecurityEventLogRepository`) resolve the exact same `PrismaService` instance (`prismaStub`) from `AppModule`.
- `UNIT_OF_WORK_PORT` resolves to the exact same instance as `PrismaUnitOfWork`.

---

## 6. DI Resolution Evidence

Verified in `apps/api/test/infrastructure/nestjs-di-wiring.test.ts`:
- `AppModule` compiles cleanly via `@nestjs/testing` `Test.createTestingModule`.
- `ID_GENERATOR_PORT` resolves to `CryptoIdGenerator` and generates valid UUID strings.
- `CLOCK_PORT` resolves to `SystemClockAdapter` and returns `Date` instances.
- All 12 Access Management Use Cases resolve cleanly from `AccessManagementModule` / `AppModule` as instances of their respective Use Case classes.

---

## 7. Verification Results (Tests, Typecheck, Lint, Build)

| Check | Command | Result |
| :--- | :--- | :--- |
| API Test Suite (Domain + Application + Infrastructure) | `pnpm --filter @repo/api exec tsx --test test/infrastructure/*.test.ts test/application/*.test.ts test/domain/*.test.ts` | **182 PASS / 0 FAIL / 0 SKIP** across **67 suites** (`4165.5609 ms`). Includes Stage 3B.4 DI wiring (`1/1 PASS`, `21.0615 ms`), Stage 3B.3 repository adapters (`9/9 PASS`, `17.4704 ms`), and Stage 3B.2 transaction foundation (`6/6 PASS`, `263.9086 ms`). |
| Workspace Typecheck | `pnpm typecheck` | **Exit code 0** across all 7 workspace projects. |
| API NestJS Build | `pnpm --filter @repo/api build` | **Exit code 0** (`nest build`). |
| Workspace Lint | `pnpm lint` | **Exit code 0** across all 7 workspace projects (`apps/api`, `apps/web`, `apps/worker`, `packages/api-contracts`, `packages/shared-types`). |

---

## 8. New & Modified Files

### New Files
- `apps/api/src/infrastructure/di/port.tokens.ts`
- `apps/api/src/infrastructure/services/crypto-id-generator.ts`
- `apps/api/src/infrastructure/services/system-clock.adapter.ts`
- `apps/api/src/infrastructure/services/index.ts`
- `apps/api/src/infrastructure/persistence/persistence.module.ts`
- `apps/api/src/modules/access-management/access-management.module.ts`
- `apps/api/test/infrastructure/nestjs-di-wiring.test.ts`
- `docs/reports/STAGE-3B.4-NESTJS-DI-WIRING-REPORT.md`

### Modified Files
- `apps/api/src/app.module.ts` — Added `PersistenceModule` and `AccessManagementModule` to `@Module.imports`.
- `apps/api/src/infrastructure/database/prisma-unit-of-work.ts` — Added `@Inject(PrismaService)` to constructor parameter for runtime DI compatibility under `tsx`/`esbuild`.
- `apps/api/src/infrastructure/repositories/prisma-user.repository.ts` — Added `@Inject(PrismaService)` to constructor parameter.
- `apps/api/src/infrastructure/repositories/prisma-role.repository.ts` — Added `@Inject(PrismaService)` to constructor parameter.
- `apps/api/src/infrastructure/repositories/prisma-permission.repository.ts` — Added `@Inject(PrismaService)` to constructor parameter.
- `apps/api/src/infrastructure/repositories/prisma-business-audit-log.repository.ts` — Added `@Inject(PrismaService)` to constructor parameter.
- `apps/api/src/infrastructure/repositories/prisma-security-event-log.repository.ts` — Added `@Inject(PrismaService)` to constructor parameter.

---

## 9. Frozen Layers Confirmation

- **Domain Layer**: Unchanged.
- **Core Ports**: Unchanged.
- **Application Use Cases (Stage 2.1 & Stage 2.2)**: Unchanged (zero `@nestjs/common` imports).
- **Transaction Foundation (Stage 3B.2)** & **Repository Adapters (Stage 3B.3)**: Business logic and query/transaction behavior unchanged; only `@Inject(PrismaService)` constructor metadata was added.
- **Prisma Schema & Migrations**: Unchanged.
- **Stage 3B.5**: Not started.

---

## 10. Known Limitations

- `nestjs-di-wiring.test.ts` overrides `PrismaService` with an in-memory stub to verify module graph compilation, singleton sharing, and DI token resolution without opening a live PostgreSQL pool inside the DI unit test. Live PostgreSQL concurrency and end-to-end transaction tests remain scoped to Stage 3B.5.
