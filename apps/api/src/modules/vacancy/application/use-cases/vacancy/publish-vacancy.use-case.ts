import {
  IBusinessAuditLogRepository,
  IClockPort,
  IJobVacancyRepository,
  IUnitOfWork,
  IDepartmentRepository,
} from '../../../../../application/ports';
import { PermissionDeniedException } from '../../../../access-management/domain';
import { VacancyLifecyclePolicy } from '../../../domain';
import {
  PublishVacancyCommand,
  InternalVacancySummaryDto,
  toInternalVacancySummary,
} from '../../dtos/vacancy.dtos';
import {
  requireVacancyForUpdate,
  requireActiveDepartment,
  saveVacancyWithAudit,
} from './vacancy-use-case-support';

export class PublishVacancyUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly vacancyRepo: IJobVacancyRepository,
    private readonly departmentRepo: IDepartmentRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly clock: IClockPort
  ) {}

  public async execute(command: PublishVacancyCommand): Promise<InternalVacancySummaryDto> {
    if (!command.actor.effectivePermissions.includes('vacancies.publish')) {
      throw new PermissionDeniedException('vacancies.publish');
    }

    return this.unitOfWork.execute(async (tx) => {
      const vacancy = await requireVacancyForUpdate(this.vacancyRepo, command.vacancyId, tx);
      VacancyLifecyclePolicy.assertCanTransition(vacancy.id, vacancy.status, 'PUBLISHED');
      await requireActiveDepartment(this.departmentRepo, vacancy.departmentId, tx);
      const before = { status: vacancy.status, publishedAt: vacancy.publishedAt };
      vacancy.publish(this.clock.now(), command.publishedAt);
      const after = { status: vacancy.status, publishedAt: vacancy.publishedAt };

      await saveVacancyWithAudit(
        this.vacancyRepo,
        this.businessAuditLogger,
        tx,
        vacancy,
        command,
        'VACANCY_PUBLISHED',
        before,
        after
      );
      return toInternalVacancySummary(vacancy);
    });
  }
}
