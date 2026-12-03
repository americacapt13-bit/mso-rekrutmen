import {
  IBusinessAuditLogRepository,
  IClockPort,
  IJobVacancyRepository,
  IUnitOfWork,
  IDepartmentRepository,
  IIdGenerator,
} from '../../../../../application/ports';
import { PermissionDeniedException } from '../../../../access-management/domain';
import { JobVacancy, VacancySlug } from '../../../domain';
import {
  CreateVacancyCommand,
  InternalVacancySummaryDto,
  toInternalVacancySummary,
} from '../../dtos/vacancy.dtos';
import {
  requireActiveDepartment,
  requireAvailableSlug,
  saveVacancyWithAudit,
} from './vacancy-use-case-support';

export class CreateVacancyUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly vacancyRepo: IJobVacancyRepository,
    private readonly departmentRepo: IDepartmentRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly idGenerator: IIdGenerator,
    private readonly clock: IClockPort
  ) {}

  public async execute(command: CreateVacancyCommand): Promise<InternalVacancySummaryDto> {
    if (!command.actor.effectivePermissions.includes('vacancies.create')) {
      throw new PermissionDeniedException('vacancies.create');
    }

    return this.unitOfWork.execute(async (tx) => {
      await requireActiveDepartment(this.departmentRepo, command.departmentId, tx);
      const slug =
        command.slug === undefined
          ? VacancySlug.fromTitle(command.title)
          : VacancySlug.create(command.slug);
      await requireAvailableSlug(this.vacancyRepo, slug.getValue(), tx);
      const now = this.clock.now();
      const vacancy = new JobVacancy({
        id: this.idGenerator.generateUuid(),
        departmentId: command.departmentId,
        title: command.title,
        slug,
        description: command.description,
        requirements: command.requirements,
        employmentType: command.employmentType ?? 'FULL_TIME',
        workLocation: command.workLocation,
        quota: command.quota,
        closingAt: command.closingAt,
        status: 'DRAFT',
        createdById: command.actor.userId,
        createdAt: now,
        updatedAt: now,
      });
      const { departmentId, title, employmentType, workLocation, quota, status, closingAt } =
        vacancy;
      const before = null;
      const after = {
        departmentId,
        title,
        slug: slug.getValue(),
        employmentType,
        workLocation,
        quota,
        status,
        closingAt,
      };

      await saveVacancyWithAudit(
        this.vacancyRepo,
        this.businessAuditLogger,
        tx,
        vacancy,
        command,
        'VACANCY_CREATED',
        before,
        after
      );
      return toInternalVacancySummary(vacancy);
    });
  }
}
