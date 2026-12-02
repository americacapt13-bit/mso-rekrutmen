import { Inject, Injectable } from '@nestjs/common';
import { Permission as PrismaPermissionRecord } from '@prisma/client';
import {
  IPermissionRepository,
  ITransactionContext,
} from '../../application/ports';
import { Permission } from '../../modules/access-management/domain';
import {
  mapPrismaDatabaseError,
  PrismaService,
  resolvePrismaClient,
} from '../database';

@Injectable()
export class PrismaPermissionRepository implements IPermissionRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  public async findById(id: string): Promise<Permission | null> {
    try {
      const record = await this.prisma.permission.findUnique({ where: { id } });
      return record ? this.toDomain(record) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByKey(canonicalKey: string): Promise<Permission | null> {
    const key = canonicalKey.trim().toLowerCase();
    try {
      const record = await this.prisma.permission.findUnique({
        where: { key },
      });
      return record ? this.toDomain(record) : null;
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByKeys(
    canonicalKeys: readonly string[],
    tx?: ITransactionContext,
  ): Promise<Permission[]> {
    const client = resolvePrismaClient(this.prisma, tx);
    const normKeys = Array.from(
      new Set(
        canonicalKeys
          .map((k) => k.trim().toLowerCase())
          .filter((k) => k.length > 0),
      ),
    );
    if (normKeys.length === 0) {
      return [];
    }

    try {
      const records = await client.permission.findMany({
        where: { key: { in: normKeys } },
        orderBy: { key: 'asc' },
      });
      return records.map((r) => this.toDomain(r));
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findAll(): Promise<Permission[]> {
    try {
      const records = await this.prisma.permission.findMany({
        orderBy: { key: 'asc' },
      });
      return records.map((r) => this.toDomain(r));
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  public async findByRoleIds(
    roleIds: readonly string[],
    tx?: ITransactionContext,
  ): Promise<Permission[]> {
    const client = resolvePrismaClient(this.prisma, tx);
    const uniqueRoleIds = Array.from(new Set(roleIds));
    if (uniqueRoleIds.length === 0) {
      return [];
    }

    try {
      const records = await client.permission.findMany({
        where: {
          rolePermissions: {
            some: {
              roleId: { in: uniqueRoleIds },
            },
          },
        },
        orderBy: { key: 'asc' },
      });
      return records.map((r) => this.toDomain(r));
    } catch (error) {
      throw mapPrismaDatabaseError(error);
    }
  }

  private toDomain(record: PrismaPermissionRecord): Permission {
    return new Permission({
      id: record.id,
      resource: record.resource,
      action: record.action,
      description: record.description,
      createdAt: record.createdAt,
    });
  }
}
