import 'reflect-metadata';
import { describe, it } from 'node:test';
import assert from 'node:assert';
import { Test } from '@nestjs/testing';

import { AppModule } from '../../src/app.module';
import {
  PrismaService,
  PrismaUnitOfWork,
} from '../../src/infrastructure/database';
import {
  BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
  CLOCK_PORT,
  ID_GENERATOR_PORT,
  PERMISSION_REPOSITORY_PORT,
  ROLE_REPOSITORY_PORT,
  SECURITY_EVENT_LOG_REPOSITORY_PORT,
  UNIT_OF_WORK_PORT,
  USER_REPOSITORY_PORT,
  USER_SESSION_REPOSITORY_PORT,
} from '../../src/infrastructure/di/port.tokens';
import {
  PrismaBusinessAuditLogRepository,
  PrismaPermissionRepository,
  PrismaRoleRepository,
  PrismaSecurityEventLogRepository,
  PrismaUserRepository,
  PrismaUserSessionRepository,
} from '../../src/infrastructure/repositories';
import {
  CryptoIdGenerator,
  SystemClockAdapter,
} from '../../src/infrastructure/services';
import {
  AssignUserRolesUseCase,
  CreateCustomRoleUseCase,
  DeactivateCustomRoleUseCase,
  DeleteCustomRoleUseCase,
  GetRoleDetailUseCase,
  GetUserEffectivePermissionsUseCase,
  GetUserRolesUseCase,
  ListPermissionsUseCase,
  ListRolesUseCase,
  RevokeUserRoleUseCase,
  UpdateCustomRoleUseCase,
  UpdateRolePermissionsUseCase,
} from '../../src/modules/access-management/application';

describe('Stage 3B.4 — NestJS DI Wiring & Module Graph Verification', () => {
  it('should resolve all 5 repositories, IUnitOfWork, service ports, all 12 Access Management use cases, and a single shared PrismaService', async () => {
    const stubPrismaService = {
      ping: async () => true,
      $connect: async () => undefined,
      $disconnect: async () => undefined,
    };

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue(stubPrismaService)
      .compile();

    try {
      // 1. Verify PrismaService singleton
      const prismaFromContainer = moduleRef.get(PrismaService);
      assert.strictEqual(prismaFromContainer, stubPrismaService);

      // 2. Verify IUnitOfWork resolves to the same PrismaUnitOfWork singleton
      const uowByToken = moduleRef.get(UNIT_OF_WORK_PORT);
      const uowByClass = moduleRef.get(PrismaUnitOfWork);
      assert.strictEqual(uowByToken instanceof PrismaUnitOfWork, true);
      assert.strictEqual(uowByToken, uowByClass);
      assert.strictEqual(
        (uowByToken as unknown as { prisma: unknown }).prisma,
        prismaFromContainer,
      );

      // 3. Verify all 6 repository tokens resolve to concrete Prisma adapters sharing the same PrismaService
      const userRepo = moduleRef.get(USER_REPOSITORY_PORT);
      const userSessionRepo = moduleRef.get(USER_SESSION_REPOSITORY_PORT);
      const roleRepo = moduleRef.get(ROLE_REPOSITORY_PORT);
      const permRepo = moduleRef.get(PERMISSION_REPOSITORY_PORT);
      const auditRepo = moduleRef.get(BUSINESS_AUDIT_LOG_REPOSITORY_PORT);
      const secRepo = moduleRef.get(SECURITY_EVENT_LOG_REPOSITORY_PORT);

      assert.strictEqual(userRepo instanceof PrismaUserRepository, true);
      assert.strictEqual(
        userSessionRepo instanceof PrismaUserSessionRepository,
        true,
      );
      assert.strictEqual(roleRepo instanceof PrismaRoleRepository, true);
      assert.strictEqual(permRepo instanceof PrismaPermissionRepository, true);
      assert.strictEqual(
        auditRepo instanceof PrismaBusinessAuditLogRepository,
        true,
      );
      assert.strictEqual(
        secRepo instanceof PrismaSecurityEventLogRepository,
        true,
      );

      for (const repo of [
        userRepo,
        userSessionRepo,
        roleRepo,
        permRepo,
        auditRepo,
        secRepo,
      ]) {
        assert.strictEqual(
          (repo as unknown as { prisma: unknown }).prisma,
          prismaFromContainer,
        );
      }

      // 4. Verify service ports
      assert.strictEqual(
        moduleRef.get(ID_GENERATOR_PORT) instanceof CryptoIdGenerator,
        true,
      );
      assert.strictEqual(
        moduleRef.get(CLOCK_PORT) instanceof SystemClockAdapter,
        true,
      );

      // 5. Verify all 12 Access Management Use Cases resolve cleanly
      const useCases = [
        ListPermissionsUseCase,
        GetRoleDetailUseCase,
        ListRolesUseCase,
        CreateCustomRoleUseCase,
        UpdateCustomRoleUseCase,
        DeactivateCustomRoleUseCase,
        DeleteCustomRoleUseCase,
        UpdateRolePermissionsUseCase,
        GetUserRolesUseCase,
        GetUserEffectivePermissionsUseCase,
        AssignUserRolesUseCase,
        RevokeUserRoleUseCase,
      ] as const;

      for (const UseCaseClass of useCases) {
        const instance = moduleRef.get(UseCaseClass, { strict: false });
        assert.strictEqual(instance instanceof UseCaseClass, true);
      }
    } finally {
      await moduleRef.close();
    }
  });
});
