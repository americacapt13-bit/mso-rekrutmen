import {
  EntityNotFoundException,
  IDepartmentRepository,
} from '../../../../../application/ports';
import { PermissionDeniedException } from '../../../../access-management/domain';
import {
  DepartmentDto,
  departmentToDto,
  GetDepartmentDetailQuery,
} from '../../dtos/department.dtos';

export class GetDepartmentDetailUseCase {
  constructor(private readonly departmentRepo: IDepartmentRepository) {}

  public async execute(
    query: GetDepartmentDetailQuery,
  ): Promise<DepartmentDto> {
    if (!query.actor.effectivePermissions.includes('departments.read')) {
      throw new PermissionDeniedException('departments.read');
    }

    const record = await this.departmentRepo.findById(query.departmentId);
    if (!record) {
      throw new EntityNotFoundException('Department', query.departmentId);
    }

    return departmentToDto(record);
  }
}
