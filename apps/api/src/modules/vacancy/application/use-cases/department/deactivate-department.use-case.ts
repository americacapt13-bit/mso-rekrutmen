import {
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IClockPort,
  IDepartmentRepository,
  IUnitOfWork,
} from '../../../../../application/ports';
import { PermissionDeniedException } from '../../../../access-management/domain';
import {
  DeactivateDepartmentCommand,
  DepartmentDto,
  departmentFromRecord,
  departmentToDto,
  departmentToRecord,
} from '../../dtos/department.dtos';

export class DeactivateDepartmentUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly departmentRepo: IDepartmentRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly clock: IClockPort,
  ) {}

  public async execute(
    command: DeactivateDepartmentCommand,
  ): Promise<DepartmentDto> {
    if (!command.actor.effectivePermissions.includes('departments.manage')) {
      throw new PermissionDeniedException('departments.manage');
    }

    return this.unitOfWork.execute(async (tx) => {
      // Exclusive row lock (FOR UPDATE) serializes against concurrent Vacancy FOR SHARE locks (R-02)
      const existingRecord = await this.departmentRepo.findByIdForUpdate(
        command.departmentId,
        tx,
      );
      if (!existingRecord) {
        throw new EntityNotFoundException('Department', command.departmentId);
      }

      const department = departmentFromRecord(existingRecord);
      const changed = department.deactivate(this.clock.now());
      if (!changed) {
        return departmentToDto(department);
      }

      await this.departmentRepo.save(departmentToRecord(department), tx);

      await this.businessAuditLogger.append(
        {
          actorId: command.actor.userId,
          action: 'DEPARTMENT_DEACTIVATED',
          resourceType: 'Department',
          resourceId: department.id,
          payloadBefore: { isActive: true },
          payloadAfter: {
            isActive: false,
            reason: command.reason ?? null,
          },
          ipAddress: command.ipAddress ?? null,
          userAgent: command.userAgent ?? null,
        },
        tx,
      );

      return departmentToDto(department);
    });
  }
}
