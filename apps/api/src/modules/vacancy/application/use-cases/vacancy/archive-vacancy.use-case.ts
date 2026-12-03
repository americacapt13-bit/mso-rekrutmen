import {
  IBusinessAuditLogRepository,
  IClockPort,
  IJobVacancyRepository,
  IUnitOfWork,
} from '../../../../../application/ports';
import { PermissionDeniedException } from '../../../../access-management/domain';
import {
  ArchiveVacancyCommand,
  InternalVacancySummaryDto,
  toInternalVacancySummary,
} from '../../dtos/vacancy.dtos';
import { requireVacancyForUpdate, saveVacancyWithAudit } from './vacancy-use-case-support';

export class ArchiveVacancyUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly vacancyRepo: IJobVacancyRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly clock: IClockPort
  ) {}

  public async execute(command: ArchiveVacancyCommand): Promise<InternalVacancySummaryDto> {
    if (!command.actor.effectivePermissions.includes('vacancies.archive')) {
      throw new PermissionDeniedException('vacancies.archive');
    }

    return this.unitOfWork.execute(async (tx) => {
      const vacancy = await requireVacancyForUpdate(this.vacancyRepo, command.vacancyId, tx);
      const before = {
        status: vacancy.status,
        closedAt: vacancy.closedAt,
        closedById: vacancy.closedById,
      };
      vacancy.archive(this.clock.now());
      const after = {
        status: vacancy.status,
        closedAt: vacancy.closedAt,
        closedById: vacancy.closedById,
      };

      await saveVacancyWithAudit(
        this.vacancyRepo,
        this.businessAuditLogger,
        tx,
        vacancy,
        command,
        'VACANCY_ARCHIVED',
        before,
        after
      );
      return toInternalVacancySummary(vacancy);
    });
  }
}
