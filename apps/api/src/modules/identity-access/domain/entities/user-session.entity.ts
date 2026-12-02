import {
  SessionExpiredException,
  SessionRevokedException,
} from '../exceptions/identity-access.exceptions';

export type SessionRevokeReason =
  | 'ROTATED'
  | 'USER_LOGOUT'
  | 'REUSE_DETECTED'
  | 'PASSWORD_CHANGED'
  | 'ADMIN_REVOCATION';

export interface UserSessionProps {
  id: string;
  userId: string;
  tokenFamilyId: string;
  refreshTokenHash: string;
  userAgent?: string | null;
  ipAddress?: string | null;
  expiresAt: Date;
  absoluteExpiresAt: Date;
  revokedAt?: Date | null;
  revokeReason?: SessionRevokeReason | null;
  lastUsedAt: Date;
  createdAt: Date;
}

/**
 * Domain Entity representing an Internal User Device Session in PostgreSQL.
 * Supports multi-device logins with RS256 token rotation and reuse detection.
 */
export class UserSession {
  public static readonly SLIDING_DURATION_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
  public static readonly ABSOLUTE_DURATION_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

  private readonly _id: string;
  private readonly _userId: string;
  private readonly _tokenFamilyId: string;
  private _refreshTokenHash: string;
  private _userAgent: string | null;
  private _ipAddress: string | null;
  private _expiresAt: Date;
  private readonly _absoluteExpiresAt: Date;
  private _revokedAt: Date | null;
  private _revokeReason: SessionRevokeReason | null;
  private _lastUsedAt: Date;
  private readonly _createdAt: Date;

  constructor(props: UserSessionProps) {
    this._id = props.id;
    this._userId = props.userId;
    this._tokenFamilyId = props.tokenFamilyId;
    this._refreshTokenHash = props.refreshTokenHash;
    this._userAgent = props.userAgent ?? null;
    this._ipAddress = props.ipAddress ?? null;
    this._expiresAt = props.expiresAt;
    this._absoluteExpiresAt = props.absoluteExpiresAt;
    this._revokedAt = props.revokedAt ?? null;
    this._revokeReason = props.revokeReason ?? null;
    this._lastUsedAt = props.lastUsedAt;
    this._createdAt = props.createdAt;
  }

  public static createInitial(params: {
    id: string;
    userId: string;
    tokenFamilyId: string;
    refreshTokenHash: string;
    userAgent?: string | null;
    ipAddress?: string | null;
    now?: Date;
  }): UserSession {
    const now = params.now || new Date();
    const absoluteExpiresAt = new Date(
      now.getTime() + UserSession.ABSOLUTE_DURATION_MS
    );
    const slidingExpiresAt = new Date(
      now.getTime() + UserSession.SLIDING_DURATION_MS
    );
    const expiresAt = new Date(
      Math.min(slidingExpiresAt.getTime(), absoluteExpiresAt.getTime())
    );

    return new UserSession({
      id: params.id,
      userId: params.userId,
      tokenFamilyId: params.tokenFamilyId,
      refreshTokenHash: params.refreshTokenHash,
      userAgent: params.userAgent,
      ipAddress: params.ipAddress,
      expiresAt,
      absoluteExpiresAt,
      revokedAt: null,
      revokeReason: null,
      lastUsedAt: now,
      createdAt: now,
    });
  }

  public get id(): string {
    return this._id;
  }

  public get userId(): string {
    return this._userId;
  }

  public get tokenFamilyId(): string {
    return this._tokenFamilyId;
  }

  public get refreshTokenHash(): string {
    return this._refreshTokenHash;
  }

  public get userAgent(): string | null {
    return this._userAgent;
  }

  public get ipAddress(): string | null {
    return this._ipAddress;
  }

  public get expiresAt(): Date {
    return this._expiresAt;
  }

  public get absoluteExpiresAt(): Date {
    return this._absoluteExpiresAt;
  }

  public get revokedAt(): Date | null {
    return this._revokedAt;
  }

  public get revokeReason(): SessionRevokeReason | null {
    return this._revokeReason;
  }

  public get lastUsedAt(): Date {
    return this._lastUsedAt;
  }

  public get createdAt(): Date {
    return this._createdAt;
  }

  public isRevoked(): boolean {
    return this._revokedAt !== null;
  }

  public isExpired(now: Date = new Date()): boolean {
    return (
      now.getTime() >= this._expiresAt.getTime() ||
      now.getTime() >= this._absoluteExpiresAt.getTime()
    );
  }

  public isValid(now: Date = new Date()): boolean {
    return !this.isRevoked() && !this.isExpired(now);
  }

  public ensureValid(now: Date = new Date()): void {
    if (this.isRevoked()) {
      throw new SessionRevokedException(this._revokeReason ?? undefined);
    }
    if (now.getTime() >= this._absoluteExpiresAt.getTime()) {
      throw new SessionExpiredException('ABSOLUTE');
    }
    if (now.getTime() >= this._expiresAt.getTime()) {
      throw new SessionExpiredException('SLIDING');
    }
  }

  public revoke(reason: SessionRevokeReason, at: Date = new Date()): void {
    this._revokedAt = at;
    this._revokeReason = reason;
  }

  public calculateNextSlidingExpiry(now: Date = new Date()): Date {
    const nextSliding = new Date(
      now.getTime() + UserSession.SLIDING_DURATION_MS
    );
    return new Date(
      Math.min(nextSliding.getTime(), this._absoluteExpiresAt.getTime())
    );
  }

  public rotate(
    newSessionId: string,
    newRefreshTokenHash: string,
    userAgent?: string | null,
    ipAddress?: string | null,
    now: Date = new Date()
  ): UserSession {
    this.ensureValid(now);

    // Revoke current session as ROTATED
    this.revoke('ROTATED', now);

    // Create next session in the same token family with preserved absolute expiry
    const newExpiresAt = this.calculateNextSlidingExpiry(now);

    return new UserSession({
      id: newSessionId,
      userId: this._userId,
      tokenFamilyId: this._tokenFamilyId,
      refreshTokenHash: newRefreshTokenHash,
      userAgent: userAgent ?? this._userAgent,
      ipAddress: ipAddress ?? this._ipAddress,
      expiresAt: newExpiresAt,
      absoluteExpiresAt: this._absoluteExpiresAt,
      revokedAt: null,
      revokeReason: null,
      lastUsedAt: now,
      createdAt: now,
    });
  }
}

