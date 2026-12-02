import type { ActorContext, DepartmentRecord } from '../../../../application/ports';
import { Department, DepartmentCode } from '../../domain';

export interface DepartmentDto {
  readonly id: string;
  readonly name: string;
  readonly code: string;
  readonly description: string | null;
  readonly isActive: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface CreateDepartmentCommand {
  readonly actor: ActorContext;
  readonly name: string;
  readonly code: string;
  readonly description?: string | null;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface GetDepartmentDetailQuery {
  readonly actor: ActorContext;
  readonly departmentId: string;
}

export interface ListDepartmentsQuery {
  readonly actor: ActorContext;
  readonly page?: number;
  readonly limit?: number;
  readonly includeInactive?: boolean;
  readonly search?: string;
}

export interface UpdateDepartmentCommand {
  readonly actor: ActorContext;
  readonly departmentId: string;
  readonly name: string;
  readonly code: string;
  readonly description?: string | null;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface ActivateDepartmentCommand {
  readonly actor: ActorContext;
  readonly departmentId: string;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export interface DeactivateDepartmentCommand {
  readonly actor: ActorContext;
  readonly departmentId: string;
  readonly reason?: string | null;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

export function departmentFromRecord(record: DepartmentRecord): Department {
  return new Department({
    id: record.id,
    name: record.name,
    code: DepartmentCode.create(record.code),
    description: record.description,
    isActive: record.isActive,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}

export function departmentToRecord(dept: Department): DepartmentRecord {
  return {
    id: dept.id,
    name: dept.name,
    code: dept.code.getValue(),
    description: dept.description,
    isActive: dept.isActive,
    createdAt: dept.createdAt,
    updatedAt: dept.updatedAt,
  };
}

export function departmentToDto(
  source: Department | DepartmentRecord,
): DepartmentDto {
  if (source instanceof Department) {
    return departmentToRecord(source);
  }
  return {
    id: source.id,
    name: source.name,
    code: source.code,
    description: source.description,
    isActive: source.isActive,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
  };
}
