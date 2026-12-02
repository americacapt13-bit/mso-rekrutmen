import { JobVacancy } from '../../../modules/vacancy/domain';
import {
  ITransactionContext,
  PaginatedResult,
  PaginationParams,
} from '../common';

export interface DepartmentRecord {
  readonly id: string;
  readonly name: string;
  readonly code: string;
  readonly description: string | null;
  readonly isActive: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface DepartmentFilterParams extends PaginationParams {
  readonly includeInactive?: boolean;
  readonly search?: string;
}

export interface PublicVacancyFilterParams extends PaginationParams {
  readonly departmentId?: string;
  readonly employmentType?: string;
  readonly search?: string;
  readonly now: Date;
}

export interface InternalVacancyFilterParams extends PaginationParams {
  readonly status?: string;
  readonly departmentId?: string;
  readonly employmentType?: string;
  readonly search?: string;
}

export interface IJobVacancyRepository {
  findById(id: string, tx?: ITransactionContext): Promise<JobVacancy | null>;
  findBySlug(
    slug: string,
    tx?: ITransactionContext,
  ): Promise<JobVacancy | null>;

  /**
   * Acquires an exclusive row lock (FOR UPDATE) when mutating or closing a vacancy.
   */
  findByIdForUpdate(
    id: string,
    tx: ITransactionContext,
  ): Promise<JobVacancy | null>;

  /**
   * Acquires a shared row lock (FOR SHARE) during public application submission
   * to deterministically serialize against concurrent vacancy closure.
   */
  findByIdForShare(
    id: string,
    tx: ITransactionContext,
  ): Promise<JobVacancy | null>;

  /**
   * Persists a JobVacancy aggregate. All status transitions MUST pass through
   * JobVacancy domain methods before calling save(); raw status bypass is forbidden.
   */
  save(vacancy: JobVacancy, tx?: ITransactionContext): Promise<void>;

  findPublicOpenVacancies(
    params: PublicVacancyFilterParams,
  ): Promise<PaginatedResult<JobVacancy>>;

  findInternalVacancies(
    params: InternalVacancyFilterParams,
  ): Promise<PaginatedResult<JobVacancy>>;
}

export interface IDepartmentRepository {
  findById(
    id: string,
    tx?: ITransactionContext,
  ): Promise<DepartmentRecord | null>;

  /**
   * Acquires a shared row lock (FOR SHARE) when creating/updating/publishing
   * a vacancy that requires an active department (R-02).
   */
  findByIdForShare(
    id: string,
    tx?: ITransactionContext,
  ): Promise<DepartmentRecord | null>;

  /**
   * Acquires an exclusive row lock (FOR UPDATE) when deactivating/updating
   * a department (R-02).
   */
  findByIdForUpdate(
    id: string,
    tx?: ITransactionContext,
  ): Promise<DepartmentRecord | null>;

  findByCode(
    code: string,
    tx?: ITransactionContext,
  ): Promise<DepartmentRecord | null>;

  findAll(
    includeInactive?: boolean,
    tx?: ITransactionContext,
  ): Promise<DepartmentRecord[]>;

  findPaginated(
    params: DepartmentFilterParams,
    tx?: ITransactionContext,
  ): Promise<PaginatedResult<DepartmentRecord>>;

  save(dept: DepartmentRecord, tx?: ITransactionContext): Promise<void>;
}
