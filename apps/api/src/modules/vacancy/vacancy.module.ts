import {
  MiddlewareConsumer,
  Module,
  NestModule,
  RequestMethod,
} from '@nestjs/common';
import {
  IBusinessAuditLogRepository,
  IClockPort,
  IDepartmentRepository,
  IIdGenerator,
  IUnitOfWork,
} from '../../application/ports';
import {
  BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
  CLOCK_PORT,
  DEPARTMENT_REPOSITORY_PORT,
  ID_GENERATOR_PORT,
  UNIT_OF_WORK_PORT,
} from '../../infrastructure/di/port.tokens';
import {
  ActivateDepartmentUseCase,
  CreateDepartmentUseCase,
  DeactivateDepartmentUseCase,
  GetDepartmentDetailUseCase,
  ListDepartmentsUseCase,
  UpdateDepartmentUseCase,
} from './application';
import {
  DepartmentsController,
  VacancyNoStoreMiddleware,
} from './presentation';

@Module({
  controllers: [DepartmentsController],
  providers: [
    VacancyNoStoreMiddleware,
    {
      provide: CreateDepartmentUseCase,
      useFactory: (
        uow: IUnitOfWork,
        departmentRepo: IDepartmentRepository,
        auditRepo: IBusinessAuditLogRepository,
        idGenerator: IIdGenerator,
        clock: IClockPort,
      ) =>
        new CreateDepartmentUseCase(
          uow,
          departmentRepo,
          auditRepo,
          idGenerator,
          clock,
        ),
      inject: [
        UNIT_OF_WORK_PORT,
        DEPARTMENT_REPOSITORY_PORT,
        BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
        ID_GENERATOR_PORT,
        CLOCK_PORT,
      ],
    },
    {
      provide: GetDepartmentDetailUseCase,
      useFactory: (departmentRepo: IDepartmentRepository) =>
        new GetDepartmentDetailUseCase(departmentRepo),
      inject: [DEPARTMENT_REPOSITORY_PORT],
    },
    {
      provide: ListDepartmentsUseCase,
      useFactory: (departmentRepo: IDepartmentRepository) =>
        new ListDepartmentsUseCase(departmentRepo),
      inject: [DEPARTMENT_REPOSITORY_PORT],
    },
    {
      provide: UpdateDepartmentUseCase,
      useFactory: (
        uow: IUnitOfWork,
        departmentRepo: IDepartmentRepository,
        auditRepo: IBusinessAuditLogRepository,
        clock: IClockPort,
      ) => new UpdateDepartmentUseCase(uow, departmentRepo, auditRepo, clock),
      inject: [
        UNIT_OF_WORK_PORT,
        DEPARTMENT_REPOSITORY_PORT,
        BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
        CLOCK_PORT,
      ],
    },
    {
      provide: ActivateDepartmentUseCase,
      useFactory: (
        uow: IUnitOfWork,
        departmentRepo: IDepartmentRepository,
        auditRepo: IBusinessAuditLogRepository,
        clock: IClockPort,
      ) => new ActivateDepartmentUseCase(uow, departmentRepo, auditRepo, clock),
      inject: [
        UNIT_OF_WORK_PORT,
        DEPARTMENT_REPOSITORY_PORT,
        BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
        CLOCK_PORT,
      ],
    },
    {
      provide: DeactivateDepartmentUseCase,
      useFactory: (
        uow: IUnitOfWork,
        departmentRepo: IDepartmentRepository,
        auditRepo: IBusinessAuditLogRepository,
        clock: IClockPort,
      ) =>
        new DeactivateDepartmentUseCase(uow, departmentRepo, auditRepo, clock),
      inject: [
        UNIT_OF_WORK_PORT,
        DEPARTMENT_REPOSITORY_PORT,
        BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
        CLOCK_PORT,
      ],
    },
  ],
  exports: [
    CreateDepartmentUseCase,
    GetDepartmentDetailUseCase,
    ListDepartmentsUseCase,
    UpdateDepartmentUseCase,
    ActivateDepartmentUseCase,
    DeactivateDepartmentUseCase,
  ],
})
export class VacancyModule implements NestModule {
  public configure(consumer: MiddlewareConsumer): void {
    consumer.apply(VacancyNoStoreMiddleware).forRoutes(
      { path: 'departments', method: RequestMethod.GET },
      { path: 'departments/:departmentId', method: RequestMethod.GET },
      { path: 'departments', method: RequestMethod.POST },
      { path: 'departments/:departmentId', method: RequestMethod.PATCH },
      {
        path: 'departments/:departmentId/activate',
        method: RequestMethod.POST,
      },
      {
        path: 'departments/:departmentId/deactivate',
        method: RequestMethod.POST,
      },
    );
  }
}
