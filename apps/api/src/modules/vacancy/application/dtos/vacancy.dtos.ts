import type { ActorContext, DepartmentRecord } from '../../../../application/ports';
import type { EmploymentType, JobVacancy, VacancyStatus } from '../../domain';

export interface PublicVacancySummaryDto {
  readonly id: string;
  readonly departmentId: string;
  readonly title: string;
  readonly slug: string;
  readonly employmentType: EmploymentType;
  readonly workLocation: string;
  readonly quota: number | null;
  readonly publishedAt: Date | null;
  readonly closingAt: Date | null;
}

export interface InternalVacancySummaryDto extends PublicVacancySummaryDto {
  readonly status: VacancyStatus;
  readonly closedAt: Date | null;
  readonly closedById: string | null;
  readonly createdById: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

type PublicDepartment = Pick<DepartmentRecord, 'id' | 'name' | 'code'>;

export interface PublicVacancyDetailDto extends PublicVacancySummaryDto {
  readonly description: string;
  readonly requirements: string;
  readonly department: PublicDepartment;
}

export interface InternalVacancyDetailDto extends InternalVacancySummaryDto {
  readonly description: string;
  readonly requirements: string;
  readonly department: PublicDepartment & Pick<DepartmentRecord, 'isActive'>;
}

interface VacancyFields {
  readonly departmentId: string;
  readonly title: string;
  readonly slug?: string;
  readonly description: string;
  readonly requirements: string;
  readonly employmentType?: EmploymentType;
  readonly workLocation: string;
  readonly quota?: number | null;
  readonly closingAt?: Date | null;
}

interface VacancyAuditContext {
  readonly actor: ActorContext;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface CreateVacancyCommand extends VacancyFields, VacancyAuditContext {}

export interface GetVacancyDetailQuery {
  readonly actor: ActorContext;
  readonly vacancyId: string;
}

export interface UpdateVacancyCommand
  extends Partial<VacancyFields>, VacancyAuditContext, GetVacancyDetailQuery {}

export interface PublishVacancyCommand extends VacancyAuditContext, GetVacancyDetailQuery {
  readonly publishedAt?: Date;
}

export interface CloseVacancyCommand extends VacancyAuditContext, GetVacancyDetailQuery {
  readonly reason?: string | null;
}

export interface ArchiveVacancyCommand extends VacancyAuditContext, GetVacancyDetailQuery {}

export interface ListPublicVacanciesQuery {
  readonly page?: number;
  readonly limit?: number;
  readonly departmentId?: string;
  readonly employmentType?: EmploymentType;
  readonly search?: string;
}

export interface ListInternalVacanciesQuery extends ListPublicVacanciesQuery {
  readonly actor: ActorContext;
  readonly status?: VacancyStatus;
}

export interface GetPublicVacancyDetailQuery {
  readonly slug: string;
}

export function toPublicVacancySummary(vacancy: JobVacancy): PublicVacancySummaryDto {
  return {
    id: vacancy.id,
    departmentId: vacancy.departmentId,
    title: vacancy.title,
    slug: vacancy.slug.getValue(),
    employmentType: vacancy.employmentType,
    workLocation: vacancy.workLocation,
    quota: vacancy.quota,
    publishedAt: vacancy.publishedAt,
    closingAt: vacancy.closingAt,
  };
}

export function toInternalVacancySummary(vacancy: JobVacancy): InternalVacancySummaryDto {
  return {
    ...toPublicVacancySummary(vacancy),
    status: vacancy.status,
    closedAt: vacancy.closedAt,
    closedById: vacancy.closedById,
    createdById: vacancy.createdById,
    createdAt: vacancy.createdAt,
    updatedAt: vacancy.updatedAt,
  };
}
