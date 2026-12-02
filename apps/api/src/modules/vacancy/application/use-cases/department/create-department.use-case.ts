import {
  DuplicateResourceException,
  IBusinessAuditLogRepository,
  IClockPort,
  IDepartmentRepository,
  IIdGenerator,
  IUnitOfWork,
} from '../../../../../application/ports';
import { PermissionDeniedException } from '../../../../access-management/domain';
import { Department, DepartmentCode } from '../../../domain';
import {
  CreateDepartmentCommand,
  DepartmentDto,
  departmentToDto,
  departmentToRecord,
} from '../../dtos/department.dtos';

export class CreateDepartmentUseCase {
  constructor(
    private readonly unitOfWork: IUnitOfWork,
    private readonly departmentRepo: IDepartmentRepository,
    private readonly businessAuditLogger: IBusinessAuditLogRepository,
    private readonly idGenerator: IIdGenerator,
    private readonly clock: IClockPort,
  ) {}

  public async execute(
    command: CreateDepartmentCommand,
  ): Promise<DepartmentDto> {
    if (!command.actor.effectivePermissions.includes('departments.manage')) {
      throw new PermissionDeniedException('departments.manage');
    }

    const code = DepartmentCode.create(command.code);
    const now = this.clock.now();
    const department = new Department({
      id: this.idGenerator.generateUuid(),
      name: command.name,
      code,
      description: command.description ?? null,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });

    return this.unitOfWork.execute(async (tx) => {
      const existing = await this.departmentRepo.findByCode(
        code.getValue(),
        tx,
      );
      if (existing) {
        throw new DuplicateResourceException(
          'DUPLICATE_DEPARTMENT_CODE',
          `Department with code "${code.getValue()}" already exists.`,
        );
      }

      const record = departmentToRecord(department);
      await this.departmentRepo.save(record, tx);

      await this.businessAuditLogger.append(
        {
          actorId: command.actor.userId,
          action: 'DEPARTMENT_CREATED',
          resourceType: 'Department',
          resourceId: department.id,
          payloadBefore: null,
          payloadAfter: {
            name: department.name,
            code: department.code.getValue(),
            description: department.description,
            isActive: department.isActive,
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
