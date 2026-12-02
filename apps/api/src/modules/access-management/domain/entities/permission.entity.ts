import { InvalidPermissionKeyException } from '../exceptions/access-management.exceptions';

export interface PermissionProps {
  id: string;
  resource: string;
  action: string;
  description?: string | null;
  createdAt?: Date;
}

/**
 * Domain Entity representing a Granular Canonical Permission.
 * Key must strictly match the canonical format: "resource.action".
 */
export class Permission {
  private readonly _id: string;
  private readonly _resource: string;
  private readonly _action: string;
  private readonly _key: string;
  private readonly _description: string | null;
  private readonly _createdAt: Date;

  constructor(props: PermissionProps) {
    const resource = props.resource?.trim().toLowerCase();
    const action = props.action?.trim().toLowerCase();

    if (!resource || !action) {
      throw new InvalidPermissionKeyException(`${props.resource}.${props.action}`);
    }

    this._id = props.id;
    this._resource = resource;
    this._action = action;
    this._key = `${resource}.${action}`;
    this._description = props.description ?? null;
    this._createdAt = props.createdAt ?? new Date();
  }

  public static create(resource: string, action: string, description?: string): Permission {
    const res = resource.trim().toLowerCase();
    const act = action.trim().toLowerCase();
    return new Permission({
      id: `${res}.${act}`,
      resource: res,
      action: act,
      description,
    });
  }

  public static createFromKey(key: string, description?: string): Permission {
    return Permission.fromKey(key.trim().toLowerCase(), key, description);
  }

  public static fromKey(id: string, key: string, description?: string): Permission {
    const parts = key.trim().toLowerCase().split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new InvalidPermissionKeyException(key);
    }
    return new Permission({
      id,
      resource: parts[0],
      action: parts[1],
      description,
    });
  }

  public get id(): string {
    return this._id;
  }

  public get resource(): string {
    return this._resource;
  }

  public get action(): string {
    return this._action;
  }

  public get key(): string {
    return this._key;
  }

  public get description(): string | null {
    return this._description;
  }

  public get createdAt(): Date {
    return this._createdAt;
  }

  public equals(other?: Permission | null): boolean {
    if (!other || !(other instanceof Permission)) {
      return false;
    }
    return this._key === other._key;
  }
}
