import {
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IClockPort,
  IDepartmentRepository,
  IUnitOfWork,
} from '../../../../../application/ports';
import { PermissionDeniedException } from '../../../../access-management/domain';
import {
  ActivateDepartmentCommand,
  DepartmentDto,
  departmentFromRecord,
  departmentToDto,
  departmentToRecord,
} from '../../dtos/department.dtos';

export class ActivateDepartmentUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly departmentRepo: IDepartmentRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly clock: IClockPort,
  ) {}

  public async execute(
    command: ActivateDepartmentCommand,
  ): Promise<DepartmentDto> {
    if (!command.actor.effectivePermissions.includes('departments.manage')) {
      throw new PermissionDeniedException('departments.manage');
    }

    return this.unitOfWork.execute(async (tx) => {
      const existingRecord = await this.departmentRepo.findByIdForUpdate(
        command.departmentId,
        tx,
      );
      if (!existingRecord) {
        throw new EntityNotFoundException('Department', command.departmentId);
      }

      const department = departmentFromRecord(existingRecord);
      const changed = department.activate(this.clock.now());
      if (!changed) {
        return departmentToDto(department);
      }

      await this.departmentRepo.save(departmentToRecord(department), tx);

      await this.businessAuditLogger.append(
        {
          actorId: command.actor.userId,
          action: 'DEPARTMENT_ACTIVATED',
          resourceType: 'Department',
          resourceId: department.id,
          payloadBefore: { isActive: false },
          payloadAfter: { isActive: true },
          ipAddress: command.ipAddress ?? null,
          userAgent: command.userAgent ?? null,
        },
        tx,
      );

      return departmentToDto(department);
    });
  }
}
