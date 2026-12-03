import {
  DuplicateResourceException,
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IDepartmentRepository,
  IJobVacancyRepository,
  ITransactionContext,
} from '../../../../../application/ports';
import { DepartmentInactiveException, JobVacancy } from '../../../domain';
import type { CreateVacancyCommand } from '../../dtos/vacancy.dtos';

export async function requireVacancyForUpdate(
  repo: IJobVacancyRepository,
  id: string,
  tx: ITransactionContext
): Promise<JobVacancy> {
  const vacancy = await repo.findByIdForUpdate(id, tx);
  if (!vacancy) {
    throw new EntityNotFoundException('JobVacancy', id);
  }
  return vacancy;
}

export async function requireActiveDepartment(
  repo: IDepartmentRepository,
  id: string,
  tx: ITransactionContext
): Promise<void> {
  const department = await repo.findByIdForShare(id, tx);
  if (!department) {
    throw new EntityNotFoundException('Department', id);
  }
  if (!department.isActive) {
    throw new DepartmentInactiveException(id);
  }
}

export async function requireAvailableSlug(
  repo: IJobVacancyRepository,
  slug: string,
  tx: ITransactionContext,
  vacancyId?: string
): Promise<void> {
  const existing = await repo.findBySlug(slug, tx);
  if (existing && existing.id !== vacancyId) {
    throw new DuplicateResourceException(
      'DUPLICATE_VACANCY_SLUG',
      `Vacancy with slug "${slug}" already exists.`
    );
  }
}

export async function saveVacancyWithAudit(
  repo: IJobVacancyRepository,
  audit: IBusinessAuditLogRepository,
  tx: ITransactionContext,
  vacancy: JobVacancy,
  context: Pick<CreateVacancyCommand, 'actor' | 'ipAddress' | 'userAgent'>,
  action:
    | 'VACANCY_CREATED'
    | 'VACANCY_UPDATED'
    | 'VACANCY_PUBLISHED'
    | 'VACANCY_CLOSED'
    | 'VACANCY_ARCHIVED',
  payloadBefore: unknown,
  payloadAfter: unknown
): Promise<void> {
  await repo.save(vacancy, tx);
  await audit.append(
    {
      actorId: context.actor.userId,
      action,
      resourceId: vacancy.id,
      resourceType: 'JobVacancy',
      ipAddress: context.ipAddress ?? null,
      userAgent: context.userAgent ?? null,
      payloadBefore,
      payloadAfter,
    },
    tx
  );
}

export function vacancyPagination(page = 1, limit = 20) {
  const take = Math.min(100, Math.max(1, Math.trunc(limit)));
  return { skip: (Math.max(1, Math.trunc(page)) - 1) * take, take };
}
