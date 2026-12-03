import {
  EntityNotFoundException,
  IDepartmentRepository,
  IJobVacancyRepository,
} from '../../../../../application/ports';
import { PermissionDeniedException } from '../../../../access-management/domain';
import {
  GetVacancyDetailQuery,
  InternalVacancyDetailDto,
  toInternalVacancySummary,
} from '../../dtos/vacancy.dtos';

export class GetVacancyDetailUseCase {
  constructor(
    private readonly vacancyRepo: IJobVacancyRepository,
    private readonly departmentRepo: IDepartmentRepository
  ) {}

  public async execute(query: GetVacancyDetailQuery): Promise<InternalVacancyDetailDto> {
    if (!query.actor.effectivePermissions.includes('vacancies.read')) {
      throw new PermissionDeniedException('vacancies.read');
    }
    const vacancy = await this.vacancyRepo.findById(query.vacancyId);
    if (!vacancy) {
      throw new EntityNotFoundException('JobVacancy', query.vacancyId);
    }
    const department = await this.departmentRepo.findById(vacancy.departmentId);
    if (!department) {
      throw new EntityNotFoundException('Department', vacancy.departmentId);
    }
    return {
      ...toInternalVacancySummary(vacancy),
      description: vacancy.description,
      requirements: vacancy.requirements,
      department: {
        id: department.id,
        name: department.name,
        code: department.code,
        isActive: department.isActive,
      },
    };
  }
}
