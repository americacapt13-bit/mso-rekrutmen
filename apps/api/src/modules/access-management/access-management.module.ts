import {
  MiddlewareConsumer,
  Module,
  NestModule,
  RequestMethod,
} from '@nestjs/common';
import {
  IBusinessAuditLogRepository,
  IClockPort,
  IIdGenerator,
  IPermissionRepository,
  IRoleRepository,
  ISecurityEventLogRepository,
  IUnitOfWork,
  IUserRepository,
} from '../../application/ports';
import {
  BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
  CLOCK_PORT,
  ID_GENERATOR_PORT,
  PERMISSION_REPOSITORY_PORT,
  ROLE_REPOSITORY_PORT,
  SECURITY_EVENT_LOG_REPOSITORY_PORT,
  UNIT_OF_WORK_PORT,
  USER_REPOSITORY_PORT,
} from '../../infrastructure/di/port.tokens';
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
} from './application';
import {
  AccessManagementNoStoreMiddleware,
  PermissionsController,
  RolesController,
  UserAccessController,
} from './presentation';

@Module({
  controllers: [PermissionsController, RolesController, UserAccessController],
  providers: [
    {
      provide: ListPermissionsUseCase,
      useFactory: (permissionRepo: IPermissionRepository) =>
        new ListPermissionsUseCase(permissionRepo),
      inject: [PERMISSION_REPOSITORY_PORT],
    },
    {
      provide: GetRoleDetailUseCase,
      useFactory: (
        roleRepo: IRoleRepository,
        permissionRepo: IPermissionRepository,
      ) => new GetRoleDetailUseCase(roleRepo, permissionRepo),
      inject: [ROLE_REPOSITORY_PORT, PERMISSION_REPOSITORY_PORT],
    },
    {
      provide: ListRolesUseCase,
      useFactory: (roleRepo: IRoleRepository) => new ListRolesUseCase(roleRepo),
      inject: [ROLE_REPOSITORY_PORT],
    },
    {
      provide: CreateCustomRoleUseCase,
      useFactory: (
        unitOfWork: IUnitOfWork,
        roleRepo: IRoleRepository,
        permissionRepo: IPermissionRepository,
        auditLogger: IBusinessAuditLogRepository,
        idGenerator: IIdGenerator,
        clock: IClockPort,
      ) =>
        new CreateCustomRoleUseCase(
          unitOfWork,
          roleRepo,
          permissionRepo,
          auditLogger,
          idGenerator,
          clock,
        ),
      inject: [
        UNIT_OF_WORK_PORT,
        ROLE_REPOSITORY_PORT,
        PERMISSION_REPOSITORY_PORT,
        BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
        ID_GENERATOR_PORT,
        CLOCK_PORT,
      ],
    },
    {
      provide: UpdateCustomRoleUseCase,
      useFactory: (
        unitOfWork: IUnitOfWork,
        roleRepo: IRoleRepository,
        permissionRepo: IPermissionRepository,
        auditLogger: IBusinessAuditLogRepository,
        clock: IClockPort,
      ) =>
        new UpdateCustomRoleUseCase(
          unitOfWork,
          roleRepo,
          permissionRepo,
          auditLogger,
          clock,
        ),
      inject: [
        UNIT_OF_WORK_PORT,
        ROLE_REPOSITORY_PORT,
        PERMISSION_REPOSITORY_PORT,
        BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
        CLOCK_PORT,
      ],
    },
    {
      provide: DeactivateCustomRoleUseCase,
      useFactory: (
        unitOfWork: IUnitOfWork,
        roleRepo: IRoleRepository,
        auditLogger: IBusinessAuditLogRepository,
        clock: IClockPort,
      ) =>
        new DeactivateCustomRoleUseCase(
          unitOfWork,
          roleRepo,
          auditLogger,
          clock,
        ),
      inject: [
        UNIT_OF_WORK_PORT,
        ROLE_REPOSITORY_PORT,
        BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
        CLOCK_PORT,
      ],
    },
    {
      provide: DeleteCustomRoleUseCase,
      useFactory: (
        unitOfWork: IUnitOfWork,
        roleRepo: IRoleRepository,
        auditLogger: IBusinessAuditLogRepository,
      ) => new DeleteCustomRoleUseCase(unitOfWork, roleRepo, auditLogger),
      inject: [
        UNIT_OF_WORK_PORT,
        ROLE_REPOSITORY_PORT,
        BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
      ],
    },
    {
      provide: UpdateRolePermissionsUseCase,
      useFactory: (
        unitOfWork: IUnitOfWork,
        roleRepo: IRoleRepository,
        permissionRepo: IPermissionRepository,
        auditLogger: IBusinessAuditLogRepository,
        clock: IClockPort,
      ) =>
        new UpdateRolePermissionsUseCase(
          unitOfWork,
          roleRepo,
          permissionRepo,
          auditLogger,
          clock,
        ),
      inject: [
        UNIT_OF_WORK_PORT,
        ROLE_REPOSITORY_PORT,
        PERMISSION_REPOSITORY_PORT,
        BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
        CLOCK_PORT,
      ],
    },
    {
      provide: GetUserRolesUseCase,
      useFactory: (userRepo: IUserRepository, roleRepo: IRoleRepository) =>
        new GetUserRolesUseCase(userRepo, roleRepo),
      inject: [USER_REPOSITORY_PORT, ROLE_REPOSITORY_PORT],
    },
    {
      provide: GetUserEffectivePermissionsUseCase,
      useFactory: (
        userRepo: IUserRepository,
        roleRepo: IRoleRepository,
        permissionRepo: IPermissionRepository,
      ) =>
        new GetUserEffectivePermissionsUseCase(
          userRepo,
          roleRepo,
          permissionRepo,
        ),
      inject: [
        USER_REPOSITORY_PORT,
        ROLE_REPOSITORY_PORT,
        PERMISSION_REPOSITORY_PORT,
      ],
    },
    {
      provide: AssignUserRolesUseCase,
      useFactory: (
        unitOfWork: IUnitOfWork,
        userRepo: IUserRepository,
        roleRepo: IRoleRepository,
        auditLogger: IBusinessAuditLogRepository,
        securityLogger: ISecurityEventLogRepository,
      ) =>
        new AssignUserRolesUseCase(
          unitOfWork,
          userRepo,
          roleRepo,
          auditLogger,
          securityLogger,
        ),
      inject: [
        UNIT_OF_WORK_PORT,
        USER_REPOSITORY_PORT,
        ROLE_REPOSITORY_PORT,
        BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
        SECURITY_EVENT_LOG_REPOSITORY_PORT,
      ],
    },
    {
      provide: RevokeUserRoleUseCase,
      useFactory: (
        unitOfWork: IUnitOfWork,
        userRepo: IUserRepository,
        roleRepo: IRoleRepository,
        auditLogger: IBusinessAuditLogRepository,
        securityLogger: ISecurityEventLogRepository,
      ) =>
        new RevokeUserRoleUseCase(
          unitOfWork,
          userRepo,
          roleRepo,
          auditLogger,
          securityLogger,
        ),
      inject: [
        UNIT_OF_WORK_PORT,
        USER_REPOSITORY_PORT,
        ROLE_REPOSITORY_PORT,
        BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
        SECURITY_EVENT_LOG_REPOSITORY_PORT,
      ],
    },
  ],
  exports: [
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
  ],
})
export class AccessManagementModule implements NestModule {
  public configure(consumer: MiddlewareConsumer): void {
    consumer.apply(AccessManagementNoStoreMiddleware).forRoutes(
      { path: 'permissions', method: RequestMethod.GET },
      { path: 'roles', method: RequestMethod.GET },
      { path: 'roles', method: RequestMethod.POST },
      { path: 'roles/:roleId', method: RequestMethod.GET },
      { path: 'roles/:roleId', method: RequestMethod.PATCH },
      { path: 'roles/:roleId', method: RequestMethod.DELETE },
      { path: 'roles/:roleId/deactivate', method: RequestMethod.POST },
      { path: 'roles/:roleId/permissions', method: RequestMethod.PUT },
      { path: 'users/:userId/roles', method: RequestMethod.GET },
      { path: 'users/:userId/roles', method: RequestMethod.PUT },
      { path: 'users/:userId/roles/:roleSlug', method: RequestMethod.DELETE },
      { path: 'users/:userId/effective-permissions', method: RequestMethod.GET },
    );
  }
}
