import {
  ApplicationStageHistory,
  JobApplication,
} from '../../../modules/application/domain';
import {
  ITransactionContext,
  PaginatedResult,
  PaginationParams,
} from '../common';

export interface ApplicationFilterParams extends PaginationParams {
  readonly vacancyId?: string;
  readonly status?: string;
  readonly assignedRecruiterId?: string;
  readonly search?: string;
}

export interface IJobApplicationRepository {
  findById(
    id: string,
    tx?: ITransactionContext,
  ): Promise<JobApplication | null>;
  findByApplicationNumber(
    appNumber: string,
    tx?: ITransactionContext,
  ): Promise<JobApplication | null>;

  /**
   * Acquires an exclusive row lock (FOR UPDATE) for stage transitions.
   */
  findByIdForUpdate(
    id: string,
    tx: ITransactionContext,
  ): Promise<JobApplication | null>;

  /**
   * Retrieves the candidate's latest application for a specific vacancy
   * to evaluate re-application policy within the transaction.
   */
  findLatestByCandidateAndVacancy(
    candidateId: string,
    vacancyId: string,
    tx: ITransactionContext,
  ): Promise<JobApplication | null>;

  save(application: JobApplication, tx?: ITransactionContext): Promise<void>;
  updateStatus(
    id: string,
    status: string,
    changedAt: Date,
    tx?: ITransactionContext,
  ): Promise<void>;
  assignRecruiter(
    applicationId: string,
    recruiterId: string,
    tx?: ITransactionContext,
  ): Promise<void>;

  findPaginated(
    params: ApplicationFilterParams,
  ): Promise<PaginatedResult<JobApplication>>;
}

export interface IApplicationStageHistoryRepository {
  /**
   * Append-only insertion into application_stage_histories.
   */
  append(
    history: ApplicationStageHistory,
    tx: ITransactionContext,
  ): Promise<void>;
  findByApplicationId(
    applicationId: string,
  ): Promise<ApplicationStageHistory[]>;
}
