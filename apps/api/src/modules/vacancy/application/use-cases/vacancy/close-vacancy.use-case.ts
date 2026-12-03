import {
  IBusinessAuditLogRepository,
  IClockPort,
  IJobVacancyRepository,
  IUnitOfWork,
} from '../../../../../application/ports';
import { PermissionDeniedException } from '../../../../access-management/domain';
import {
  CloseVacancyCommand,
  InternalVacancySummaryDto,
  toInternalVacancySummary,
} from '../../dtos/vacancy.dtos';
import { requireVacancyForUpdate, saveVacancyWithAudit } from './vacancy-use-case-support';

export class CloseVacancyUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly vacancyRepo: IJobVacancyRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly clock: IClockPort
  ) {}

  public async execute(command: CloseVacancyCommand): Promise<InternalVacancySummaryDto> {
    if (!command.actor.effectivePermissions.includes('vacancies.close')) {
      throw new PermissionDeniedException('vacancies.close');
    }

    return this.unitOfWork.execute(async (tx) => {
      const vacancy = await requireVacancyForUpdate(this.vacancyRepo, command.vacancyId, tx);
      const before = {
        status: vacancy.status,
        closedAt: vacancy.closedAt,
        closedById: vacancy.closedById,
      };
      vacancy.close(command.actor.userId, this.clock.now());
      const after = {
        status: vacancy.status,
        closedAt: vacancy.closedAt,
        closedById: vacancy.closedById,
        reason: command.reason ?? null,
      };

      await saveVacancyWithAudit(
        this.vacancyRepo,
        this.businessAuditLogger,
        tx,
        vacancy,
        command,
        'VACANCY_CLOSED',
        before,
        after
      );
      return toInternalVacancySummary(vacancy);
    });
  }
}
