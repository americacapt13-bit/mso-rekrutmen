import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import {
  IBusinessAuditLogRepository,
  IClockPort,
  IDepartmentRepository,
  IJobVacancyRepository,
  IIdGenerator,
  IUnitOfWork,
} from '../../application/ports';
import {
  BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
  CLOCK_PORT,
  DEPARTMENT_REPOSITORY_PORT,
  JOB_VACANCY_REPOSITORY_PORT,
  ID_GENERATOR_PORT,
  UNIT_OF_WORK_PORT,
} from '../../infrastructure/di/port.tokens';
import {
  CreateVacancyUseCase,
  UpdateVacancyUseCase,
  PublishVacancyUseCase,
  CloseVacancyUseCase,
  ArchiveVacancyUseCase,
  GetVacancyDetailUseCase,
  ListInternalVacanciesUseCase,
  GetPublicVacancyDetailUseCase,
  ListPublicVacanciesUseCase,
  ActivateDepartmentUseCase,
  CreateDepartmentUseCase,
  DeactivateDepartmentUseCase,
  GetDepartmentDetailUseCase,
  ListDepartmentsUseCase,
  UpdateDepartmentUseCase,
} from './application';
import {
  DepartmentsController,
  VacanciesController,
  PublicVacanciesController,
  VacancyNoStoreMiddleware,
} from './presentation';

@Module({
  controllers: [DepartmentsController, VacanciesController, PublicVacanciesController],
  providers: [
    {
      provide: CreateVacancyUseCase,
      useFactory: (
        uow: IUnitOfWork,
        vacancyRepo: IJobVacancyRepository,
        departmentRepo: IDepartmentRepository,
        audit: IBusinessAuditLogRepository,
        idGenerator: IIdGenerator,
        clock: IClockPort
      ) => new CreateVacancyUseCase(uow, vacancyRepo, departmentRepo, audit, idGenerator, clock),
      inject: [
        UNIT_OF_WORK_PORT,
        JOB_VACANCY_REPOSITORY_PORT,
        DEPARTMENT_REPOSITORY_PORT,
        BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
        ID_GENERATOR_PORT,
        CLOCK_PORT,
      ],
    },
    {
      provide: UpdateVacancyUseCase,
      useFactory: (
        uow: IUnitOfWork,
        vacancyRepo: IJobVacancyRepository,
        departmentRepo: IDepartmentRepository,
        audit: IBusinessAuditLogRepository,
        clock: IClockPort
      ) => new UpdateVacancyUseCase(uow, vacancyRepo, departmentRepo, audit, clock),
      inject: [
        UNIT_OF_WORK_PORT,
        JOB_VACANCY_REPOSITORY_PORT,
        DEPARTMENT_REPOSITORY_PORT,
        BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
        CLOCK_PORT,
      ],
    },
    {
      provide: PublishVacancyUseCase,
      useFactory: (
        uow: IUnitOfWork,
        vacancyRepo: IJobVacancyRepository,
        departmentRepo: IDepartmentRepository,
        audit: IBusinessAuditLogRepository,
        clock: IClockPort
      ) => new PublishVacancyUseCase(uow, vacancyRepo, departmentRepo, audit, clock),
      inject: [
        UNIT_OF_WORK_PORT,
        JOB_VACANCY_REPOSITORY_PORT,
        DEPARTMENT_REPOSITORY_PORT,
        BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
        CLOCK_PORT,
      ],
    },
    {
      provide: CloseVacancyUseCase,
      useFactory: (
        uow: IUnitOfWork,
        vacancyRepo: IJobVacancyRepository,
        audit: IBusinessAuditLogRepository,
        clock: IClockPort
      ) => new CloseVacancyUseCase(uow, vacancyRepo, audit, clock),
      inject: [
        UNIT_OF_WORK_PORT,
        JOB_VACANCY_REPOSITORY_PORT,
        BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
        CLOCK_PORT,
      ],
    },
    {
      provide: ArchiveVacancyUseCase,
      useFactory: (
        uow: IUnitOfWork,
        vacancyRepo: IJobVacancyRepository,
        audit: IBusinessAuditLogRepository,
        clock: IClockPort
      ) => new ArchiveVacancyUseCase(uow, vacancyRepo, audit, clock),
      inject: [
        UNIT_OF_WORK_PORT,
        JOB_VACANCY_REPOSITORY_PORT,
        BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
        CLOCK_PORT,
      ],
    },
    {
      provide: GetVacancyDetailUseCase,
      useFactory: (vacancyRepo: IJobVacancyRepository, departmentRepo: IDepartmentRepository) =>
        new GetVacancyDetailUseCase(vacancyRepo, departmentRepo),
      inject: [JOB_VACANCY_REPOSITORY_PORT, DEPARTMENT_REPOSITORY_PORT],
    },
    {
      provide: ListInternalVacanciesUseCase,
      useFactory: (vacancyRepo: IJobVacancyRepository) =>
        new ListInternalVacanciesUseCase(vacancyRepo),
      inject: [JOB_VACANCY_REPOSITORY_PORT],
    },
    {
      provide: GetPublicVacancyDetailUseCase,
      useFactory: (
        vacancyRepo: IJobVacancyRepository,
        departmentRepo: IDepartmentRepository,
        clock: IClockPort
      ) => new GetPublicVacancyDetailUseCase(vacancyRepo, departmentRepo, clock),
      inject: [JOB_VACANCY_REPOSITORY_PORT, DEPARTMENT_REPOSITORY_PORT, CLOCK_PORT],
    },
    {
      provide: ListPublicVacanciesUseCase,
      useFactory: (vacancyRepo: IJobVacancyRepository, clock: IClockPort) =>
        new ListPublicVacanciesUseCase(vacancyRepo, clock),
      inject: [JOB_VACANCY_REPOSITORY_PORT, CLOCK_PORT],
    },
    VacancyNoStoreMiddleware,
    {
      provide: CreateDepartmentUseCase,
      useFactory: (
        uow: IUnitOfWork,
        departmentRepo: IDepartmentRepository,
        auditRepo: IBusinessAuditLogRepository,
        idGenerator: IIdGenerator,
        clock: IClockPort
      ) => new CreateDepartmentUseCase(uow, departmentRepo, auditRepo, idGenerator, clock),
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
        clock: IClockPort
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
        clock: IClockPort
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
        clock: IClockPort
      ) => new DeactivateDepartmentUseCase(uow, departmentRepo, auditRepo, clock),
      inject: [
        UNIT_OF_WORK_PORT,
        DEPARTMENT_REPOSITORY_PORT,
        BUSINESS_AUDIT_LOG_REPOSITORY_PORT,
        CLOCK_PORT,
      ],
    },
  ],
  exports: [
    CreateVacancyUseCase,
    UpdateVacancyUseCase,
    PublishVacancyUseCase,
    CloseVacancyUseCase,
    ArchiveVacancyUseCase,
    GetVacancyDetailUseCase,
    ListInternalVacanciesUseCase,
    GetPublicVacancyDetailUseCase,
    ListPublicVacanciesUseCase,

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
      VacanciesController,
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
      }
    );
  }
}
