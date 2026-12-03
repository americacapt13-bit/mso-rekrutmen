import {
  IBusinessAuditLogRepository,
  IClockPort,
  IJobVacancyRepository,
  IUnitOfWork,
  IDepartmentRepository,
} from '../../../../../application/ports';
import { PermissionDeniedException } from '../../../../access-management/domain';
import {
  InvalidVacancyTransitionException,
  JobVacancy,
  VacancyAlreadyClosedException,
  VacancySlug,
} from '../../../domain';
import {
  UpdateVacancyCommand,
  InternalVacancySummaryDto,
  toInternalVacancySummary,
} from '../../dtos/vacancy.dtos';
import {
  requireVacancyForUpdate,
  requireActiveDepartment,
  requireAvailableSlug,
  saveVacancyWithAudit,
} from './vacancy-use-case-support';

function snapshot(vacancy: JobVacancy) {
  return {
    ...toInternalVacancySummary(vacancy),
    description: vacancy.description,
    requirements: vacancy.requirements,
  };
}

export class UpdateVacancyUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly vacancyRepo: IJobVacancyRepository,
    private readonly departmentRepo: IDepartmentRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly clock: IClockPort
  ) {}

  public async execute(command: UpdateVacancyCommand): Promise<InternalVacancySummaryDto> {
    if (!command.actor.effectivePermissions.includes('vacancies.update')) {
      throw new PermissionDeniedException('vacancies.update');
    }

    return this.unitOfWork.execute(async (tx) => {
      const vacancy = await requireVacancyForUpdate(this.vacancyRepo, command.vacancyId, tx);
      if (vacancy.isClosed()) {
        throw new VacancyAlreadyClosedException(vacancy.id);
      }
      if (vacancy.isArchived()) {
        throw new InvalidVacancyTransitionException(
          'ARCHIVED',
          'ARCHIVED',
          'Archived vacancy is read-only and cannot be edited'
        );
      }

      const slug = command.slug === undefined ? undefined : VacancySlug.create(command.slug);
      const slugChanged = slug !== undefined && !slug.equals(vacancy.slug);
      if (vacancy.isPublished() && slugChanged) {
        throw new InvalidVacancyTransitionException(
          'PUBLISHED',
          'PUBLISHED',
          'Vacancy slug cannot be modified after publication'
        );
      }
      const departmentId = command.departmentId?.trim();
      if (departmentId !== undefined && departmentId !== vacancy.departmentId) {
        await requireActiveDepartment(this.departmentRepo, departmentId, tx);
      }
      if (slugChanged) {
        await requireAvailableSlug(this.vacancyRepo, slug.getValue(), tx, vacancy.id);
      }
      const before = snapshot(vacancy);
      vacancy.updateDetails({ ...command, departmentId, slug }, this.clock.now());
      const after = snapshot(vacancy);

      await saveVacancyWithAudit(
        this.vacancyRepo,
        this.businessAuditLogger,
        tx,
        vacancy,
        command,
        'VACANCY_UPDATED',
        before,
        after
      );
      return toInternalVacancySummary(vacancy);
    });
  }
}
