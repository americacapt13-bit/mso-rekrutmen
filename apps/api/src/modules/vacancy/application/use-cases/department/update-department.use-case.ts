import {
  DuplicateResourceException,
  EntityNotFoundException,
  IBusinessAuditLogRepository,
  IClockPort,
  IDepartmentRepository,
  IUnitOfWork,
} from '../../../../../application/ports';
import { PermissionDeniedException } from '../../../../access-management/domain';
import { DepartmentCode } from '../../../domain';
import {
  DepartmentDto,
  departmentFromRecord,
  departmentToDto,
  departmentToRecord,
  UpdateDepartmentCommand,
} from '../../dtos/department.dtos';

export class UpdateDepartmentUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly departmentRepo: IDepartmentRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly clock: IClockPort,
  ) {}

  public async execute(
    command: UpdateDepartmentCommand,
  ): Promise<DepartmentDto> {
    if (!command.actor.effectivePermissions.includes('departments.manage')) {
      throw new PermissionDeniedException('departments.manage');
    }

    const nextCode = DepartmentCode.create(command.code);

    return this.unitOfWork.execute(async (tx) => {
      const existingRecord = await this.departmentRepo.findByIdForUpdate(
        command.departmentId,
        tx,
      );
      if (!existingRecord) {
        throw new EntityNotFoundException('Department', command.departmentId);
      }

      const department = departmentFromRecord(existingRecord);
      const payloadBefore = {
        name: department.name,
        code: department.code.getValue(),
        description: department.description,
      };

      if (!nextCode.equals(department.code)) {
        const conflict = await this.departmentRepo.findByCode(
          nextCode.getValue(),
          tx,
        );
        if (conflict && conflict.id !== department.id) {
          throw new DuplicateResourceException(
            'DUPLICATE_DEPARTMENT_CODE',
            `Department with code "${nextCode.getValue()}" already exists.`,
          );
        }
      }

      const changed = department.updateDetails(
        {
          name: command.name,
          code: nextCode,
          description:
            command.description === undefined
              ? department.description
              : command.description,
        },
        this.clock.now(),
      );

      if (!changed) {
        return departmentToDto(department);
      }

      await this.departmentRepo.save(departmentToRecord(department), tx);

      await this.businessAuditLogger.append(
        {
          actorId: command.actor.userId,
          action: 'DEPARTMENT_UPDATED',
          resourceType: 'Department',
          resourceId: department.id,
          payloadBefore,
          payloadAfter: {
            name: department.name,
            code: department.code.getValue(),
            description: department.description,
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
