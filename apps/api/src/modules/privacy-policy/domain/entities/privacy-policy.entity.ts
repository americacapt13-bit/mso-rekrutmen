import {
  PrivacyPolicyContentFormat,
  isValidPrivacyPolicyContentFormat,
} from '../enums/privacy-policy-content-format.enum';
import {
  PrivacyPolicyStatus,
  isValidPrivacyPolicyStatus,
} from '../enums/privacy-policy-status.enum';
import {
  InvalidPrivacyPolicyContentException,
  InvalidPrivacyPolicyInputException,
  InvalidPrivacyPolicyRevisionException,
  InvalidPrivacyPolicyTimestampException,
  InvalidPrivacyPolicyTransitionException,
  PublishedPolicyImmutableException,
} from '../exceptions/privacy-policy.exceptions';
import { PrivacyPolicyVersion } from '../value-objects/privacy-policy-version.vo';

export const PRIVACY_POLICY_MAX_TITLE_LENGTH = 255;
export const PRIVACY_POLICY_MAX_CONTENT_UTF8_BYTES = 262_144; // 256 KiB
export const PRIVACY_POLICY_MAX_CHANGE_NOTES_LENGTH = 2_000;
export const PRIVACY_POLICY_MAX_REVISION = 2_147_483_647; // PostgreSQL INT4 upper bound

const CANONICAL_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOWERCASE_SHA256_REGEX = /^[0-9a-f]{64}$/;

/**
 * Pure UTF-8 byte length calculation without Node.js Buffer dependency
 * so Domain Layer remains 100% runtime-agnostic and AST-pure.
 */
function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      // Surrogate pair (4 UTF-8 bytes) if followed by valid low surrogate
      if (i + 1 < value.length) {
        const next = value.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          i += 1;
          continue;
        }
      }
      bytes += 3;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function cloneDate(value: Date): Date {
  return new Date(value.getTime());
}

function assertValidUuid(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || !CANONICAL_UUID_REGEX.test(value)) {
    throw new InvalidPrivacyPolicyInputException(
      `${fieldName} must be a valid canonical UUID.`,
    );
  }
  return value;
}

function assertValidDate(value: unknown, fieldName: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new InvalidPrivacyPolicyTimestampException(
      `${fieldName} must be a valid Date.`,
    );
  }
  return cloneDate(value);
}

function assertValidTitle(value: unknown): string {
  if (typeof value !== 'string') {
    throw new InvalidPrivacyPolicyInputException('Title must be a string.');
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new InvalidPrivacyPolicyInputException('Title cannot be blank.');
  }
  if (trimmed.length > PRIVACY_POLICY_MAX_TITLE_LENGTH) {
    throw new InvalidPrivacyPolicyInputException(
      `Title cannot exceed ${PRIVACY_POLICY_MAX_TITLE_LENGTH} characters.`,
    );
  }
  return trimmed;
}

function assertValidContent(value: unknown): string {
  if (typeof value !== 'string') {
    throw new InvalidPrivacyPolicyContentException('Content must be a string.');
  }
  if (value.trim().length === 0) {
    throw new InvalidPrivacyPolicyContentException('Content cannot be blank.');
  }
  if (utf8ByteLength(value) > PRIVACY_POLICY_MAX_CONTENT_UTF8_BYTES) {
    throw new InvalidPrivacyPolicyContentException(
      `Content exceeds maximum allowed size of ${PRIVACY_POLICY_MAX_CONTENT_UTF8_BYTES} UTF-8 bytes.`,
    );
  }
  return value;
}

function assertValidSha256(value: unknown): string {
  if (typeof value !== 'string' || !LOWERCASE_SHA256_REGEX.test(value)) {
    throw new InvalidPrivacyPolicyContentException(
      'contentSha256 must be a 64-character lowercase hexadecimal SHA-256 digest.',
    );
  }
  return value;
}

function assertValidChangeNotes(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new InvalidPrivacyPolicyInputException(
      'changeNotes must be a string or null.',
    );
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > PRIVACY_POLICY_MAX_CHANGE_NOTES_LENGTH) {
    throw new InvalidPrivacyPolicyInputException(
      `changeNotes cannot exceed ${PRIVACY_POLICY_MAX_CHANGE_NOTES_LENGTH} characters.`,
    );
  }
  return trimmed;
}

function assertValidRevision(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > PRIVACY_POLICY_MAX_REVISION
  ) {
    throw new InvalidPrivacyPolicyRevisionException(
      `Revision must be a safe positive integer between 1 and ${PRIVACY_POLICY_MAX_REVISION}.`,
    );
  }
  return value;
}

export interface CreatePrivacyPolicyDraftParams {
  readonly id: string;
  readonly version: PrivacyPolicyVersion | string;
  readonly title: string;
  readonly content: string;
  readonly contentFormat: PrivacyPolicyContentFormat;
  readonly contentSha256: string;
  readonly changeNotes?: string | null;
  readonly createdById: string;
  readonly createdAt: Date;
}

export interface UpdatePrivacyPolicyDraftParams {
  readonly version?: PrivacyPolicyVersion | string;
  readonly title?: string;
  readonly content?: string;
  readonly contentSha256?: string;
  readonly changeNotes?: string | null;
  readonly updatedById: string;
  readonly updatedAt: Date;
}

export interface PublishPrivacyPolicyParams {
  readonly publishedById: string;
  readonly publishedAt: Date;
}

export interface ArchivePrivacyPolicyParams {
  readonly archivedAt: Date;
}

export interface RehydratePrivacyPolicyProps {
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly content: string;
  readonly contentFormat: PrivacyPolicyContentFormat | string;
  readonly contentSha256: string;
  readonly status: PrivacyPolicyStatus | string;
  readonly changeNotes: string | null;
  readonly revision: number;
  readonly createdById: string;
  readonly updatedById: string | null;
  readonly publishedById: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly publishedAt: Date | null;
  readonly archivedAt: Date | null;
}

/**
 * PrivacyPolicy Domain Aggregate (`DRAFT -> ACTIVE -> ARCHIVED`).
 *
 * Architectural & Security Trust Boundary Notes (`R03`, `R04`):
 * - Structural content invariants (non-blank, <= 256 KiB UTF-8, lowercase 64-hex SHA-256 format,
 *   paired content + digest updates) are enforced here.
 * - The pure Domain layer does NOT independently compute or cryptographically verify that
 *   `contentSha256` matches the SHA-256 of `content` bytes (keeping Domain free of Node `crypto`
 *   and Markdown parser dependencies). Trusted digest computation on draft create/update and
 *   cryptographic digest verification on publication belong to `IPrivacyPolicyContentValidator`
 *   in Stage 4B.6A.5; arbitrary caller-supplied digests must NEVER be trusted.
 * - Single-active-policy enforcement, advisory locking, optimistic revision comparison,
 *   and transactional audit logging belong to future persistence/application layers.
 */
export class PrivacyPolicy {
  private readonly _id: string;
  private _version: PrivacyPolicyVersion;
  private _title: string;
  private _content: string;
  private readonly _contentFormat: PrivacyPolicyContentFormat;
  private _contentSha256: string;
  private _status: PrivacyPolicyStatus;
  private _changeNotes: string | null;
  private _revision: number;
  private readonly _createdById: string;
  private _updatedById: string | null;
  private _publishedById: string | null;
  private readonly _createdAt: Date;
  private _updatedAt: Date;
  private _publishedAt: Date | null;
  private _archivedAt: Date | null;

  private constructor(props: {
    id: string;
    version: PrivacyPolicyVersion;
    title: string;
    content: string;
    contentFormat: PrivacyPolicyContentFormat;
    contentSha256: string;
    status: PrivacyPolicyStatus;
    changeNotes: string | null;
    revision: number;
    createdById: string;
    updatedById: string | null;
    publishedById: string | null;
    createdAt: Date;
    updatedAt: Date;
    publishedAt: Date | null;
    archivedAt: Date | null;
  }) {
    this._id = props.id;
    this._version = props.version;
    this._title = props.title;
    this._content = props.content;
    this._contentFormat = props.contentFormat;
    this._contentSha256 = props.contentSha256;
    this._status = props.status;
    this._changeNotes = props.changeNotes;
    this._revision = props.revision;
    this._createdById = props.createdById;
    this._updatedById = props.updatedById;
    this._publishedById = props.publishedById;
    this._createdAt = cloneDate(props.createdAt);
    this._updatedAt = cloneDate(props.updatedAt);
    this._publishedAt = props.publishedAt ? cloneDate(props.publishedAt) : null;
    this._archivedAt = props.archivedAt ? cloneDate(props.archivedAt) : null;
  }

  public static createDraft(
    params: CreatePrivacyPolicyDraftParams,
  ): PrivacyPolicy {
    const id = assertValidUuid(params.id, 'id');
    const version =
      params.version instanceof PrivacyPolicyVersion
        ? params.version
        : PrivacyPolicyVersion.create(params.version);
    const title = assertValidTitle(params.title);
    const content = assertValidContent(params.content);
    if (!isValidPrivacyPolicyContentFormat(params.contentFormat)) {
      throw new InvalidPrivacyPolicyContentException(
        `Unsupported privacy policy content format "${String(params.contentFormat)}".`,
      );
    }
    const contentSha256 = assertValidSha256(params.contentSha256);
    const changeNotes = assertValidChangeNotes(params.changeNotes);
    const createdById = assertValidUuid(params.createdById, 'createdById');
    const createdAt = assertValidDate(params.createdAt, 'createdAt');

    return new PrivacyPolicy({
      id,
      version,
      title,
      content,
      contentFormat: params.contentFormat,
      contentSha256,
      status: PrivacyPolicyStatus.DRAFT,
      changeNotes,
      revision: 1,
      createdById,
      updatedById: null,
      publishedById: null,
      createdAt,
      updatedAt: cloneDate(createdAt),
      publishedAt: null,
      archivedAt: null,
    });
  }

  /**
   * Lossless persistence rehydration without business transitions, revision increments,
   * or silent normalization of stored version/content/timestamps.
   */
  public static rehydrate(props: RehydratePrivacyPolicyProps): PrivacyPolicy {
    const id = assertValidUuid(props.id, 'id');
    const version = PrivacyPolicyVersion.create(props.version);

    if (
      typeof props.title !== 'string' ||
      props.title.trim().length === 0 ||
      props.title.length > PRIVACY_POLICY_MAX_TITLE_LENGTH
    ) {
      throw new InvalidPrivacyPolicyInputException(
        'Persisted privacy policy title is invalid.',
      );
    }
    const content = assertValidContent(props.content);
    if (!isValidPrivacyPolicyContentFormat(props.contentFormat)) {
      throw new InvalidPrivacyPolicyContentException(
        `Persisted privacy policy content format "${String(props.contentFormat)}" is invalid.`,
      );
    }
    const contentSha256 = assertValidSha256(props.contentSha256);
    if (!isValidPrivacyPolicyStatus(props.status)) {
      throw new InvalidPrivacyPolicyTransitionException(
        `Persisted privacy policy status "${String(props.status)}" is invalid.`,
      );
    }
    if (props.changeNotes !== null && typeof props.changeNotes !== 'string') {
      throw new InvalidPrivacyPolicyInputException(
        'Persisted changeNotes must be a string or null.',
      );
    }

    const revision = assertValidRevision(props.revision);
    const createdById = assertValidUuid(props.createdById, 'createdById');
    const updatedById =
      props.updatedById === null
        ? null
        : assertValidUuid(props.updatedById, 'updatedById');
    const publishedById =
      props.publishedById === null
        ? null
        : assertValidUuid(props.publishedById, 'publishedById');
    const createdAt = assertValidDate(props.createdAt, 'createdAt');
    const updatedAt = assertValidDate(props.updatedAt, 'updatedAt');
    const publishedAt =
      props.publishedAt === null
        ? null
        : assertValidDate(props.publishedAt, 'publishedAt');
    const archivedAt =
      props.archivedAt === null
        ? null
        : assertValidDate(props.archivedAt, 'archivedAt');

    // Lifecycle metadata consistency invariants
    if (props.status === PrivacyPolicyStatus.DRAFT) {
      if (
        publishedById !== null ||
        publishedAt !== null ||
        archivedAt !== null
      ) {
        throw new InvalidPrivacyPolicyTransitionException(
          'Persisted DRAFT privacy policy cannot contain publication or archival metadata.',
        );
      }
    } else if (props.status === PrivacyPolicyStatus.ACTIVE) {
      if (
        publishedById === null ||
        publishedAt === null ||
        archivedAt !== null
      ) {
        throw new InvalidPrivacyPolicyTransitionException(
          'Persisted ACTIVE privacy policy requires publication metadata and null archivedAt.',
        );
      }
    } else if (props.status === PrivacyPolicyStatus.ARCHIVED) {
      if (
        publishedById === null ||
        publishedAt === null ||
        archivedAt === null
      ) {
        throw new InvalidPrivacyPolicyTransitionException(
          'Persisted ARCHIVED privacy policy requires publication and archival metadata.',
        );
      }
      if (archivedAt.getTime() < publishedAt.getTime()) {
        throw new InvalidPrivacyPolicyTimestampException(
          'Persisted ARCHIVED privacy policy archivedAt cannot be earlier than publishedAt.',
        );
      }
    }

    return new PrivacyPolicy({
      id,
      version,
      title: props.title,
      content,
      contentFormat: props.contentFormat,
      contentSha256,
      status: props.status,
      changeNotes: props.changeNotes,
      revision,
      createdById,
      updatedById,
      publishedById,
      createdAt,
      updatedAt,
      publishedAt,
      archivedAt,
    });
  }

  /**
   * Mutates editable draft fields atomically (all validations succeed before any mutation).
   * When `content` is supplied, `contentSha256` MUST also be supplied (and vice versa)
   * to preserve paired-field consistency. Cryptographic verification that `contentSha256`
   * matches `content` bytes is enforced by `IPrivacyPolicyContentValidator` (Stage 4B.6A.5).
   */
  public updateDraft(params: UpdatePrivacyPolicyDraftParams): void {
    if (this._status !== PrivacyPolicyStatus.DRAFT) {
      throw new PublishedPolicyImmutableException(
        `Cannot edit privacy policy in status "${this._status}". Only DRAFT policies can be updated.`,
      );
    }

    if (this._revision >= PRIVACY_POLICY_MAX_REVISION) {
      throw new InvalidPrivacyPolicyRevisionException(
        `Privacy policy revision cannot exceed ${PRIVACY_POLICY_MAX_REVISION}.`,
      );
    }

    const updatedById = assertValidUuid(params.updatedById, 'updatedById');
    const updatedAt = assertValidDate(params.updatedAt, 'updatedAt');

    const hasContent = params.content !== undefined;
    const hasDigest = params.contentSha256 !== undefined;
    if (hasContent !== hasDigest) {
      throw new InvalidPrivacyPolicyContentException(
        'Updating draft content requires supplying both content and its matching contentSha256 together.',
      );
    }

    const nextVersion =
      params.version !== undefined
        ? params.version instanceof PrivacyPolicyVersion
          ? params.version
          : PrivacyPolicyVersion.create(params.version)
        : this._version;
    const nextTitle =
      params.title !== undefined ? assertValidTitle(params.title) : this._title;
    const nextContent =
      params.content !== undefined
        ? assertValidContent(params.content)
        : this._content;
    const nextSha256 =
      params.contentSha256 !== undefined
        ? assertValidSha256(params.contentSha256)
        : this._contentSha256;
    const nextChangeNotes =
      params.changeNotes !== undefined
        ? assertValidChangeNotes(params.changeNotes)
        : this._changeNotes;

    // Commit validated changes atomically
    this._version = nextVersion;
    this._title = nextTitle;
    this._content = nextContent;
    this._contentSha256 = nextSha256;
    this._changeNotes = nextChangeNotes;
    this._updatedById = updatedById;
    this._updatedAt = updatedAt;
    this._revision += 1;
  }

  public assertDraftDeletable(): void {
    if (this._status !== PrivacyPolicyStatus.DRAFT) {
      throw new PublishedPolicyImmutableException(
        `Cannot delete privacy policy in status "${this._status}". Only unpublished DRAFT policies may be deleted.`,
      );
    }
  }

  /**
   * Transitions `DRAFT -> ACTIVE` preserving exact reviewed draft fields & revision.
   */
  public publish(params: PublishPrivacyPolicyParams): void {
    if (this._status !== PrivacyPolicyStatus.DRAFT) {
      throw new InvalidPrivacyPolicyTransitionException(
        `Cannot publish privacy policy from status "${this._status}". Only DRAFT policies can be published.`,
      );
    }

    const publishedById = assertValidUuid(
      params.publishedById,
      'publishedById',
    );
    const publishedAt = assertValidDate(params.publishedAt, 'publishedAt');

    this._status = PrivacyPolicyStatus.ACTIVE;
    this._publishedById = publishedById;
    this._publishedAt = cloneDate(publishedAt);
    this._updatedAt = cloneDate(publishedAt);
  }

  /**
   * Transitions `ACTIVE -> ARCHIVED` (intended exclusively for atomic replacement publication).
   * Preserves all published content, version, digest, revision, and publication metadata.
   */
  public archive(params: ArchivePrivacyPolicyParams): void {
    if (this._status !== PrivacyPolicyStatus.ACTIVE) {
      throw new InvalidPrivacyPolicyTransitionException(
        `Cannot archive privacy policy from status "${this._status}". Only ACTIVE policies can be archived.`,
      );
    }

    const archivedAt = assertValidDate(params.archivedAt, 'archivedAt');
    if (
      this._publishedAt !== null &&
      archivedAt.getTime() < this._publishedAt.getTime()
    ) {
      throw new InvalidPrivacyPolicyTimestampException(
        'archivedAt cannot be earlier than publishedAt.',
      );
    }

    this._status = PrivacyPolicyStatus.ARCHIVED;
    this._archivedAt = cloneDate(archivedAt);
    this._updatedAt = cloneDate(archivedAt);
  }

  // Read-only getters (defensive Date cloning prevents external state mutation)
  public get id(): string {
    return this._id;
  }

  public get version(): PrivacyPolicyVersion {
    return this._version;
  }

  public get title(): string {
    return this._title;
  }

  public get content(): string {
    return this._content;
  }

  public get contentFormat(): PrivacyPolicyContentFormat {
    return this._contentFormat;
  }

  public get contentSha256(): string {
    return this._contentSha256;
  }

  public get status(): PrivacyPolicyStatus {
    return this._status;
  }

  public get changeNotes(): string | null {
    return this._changeNotes;
  }

  public get revision(): number {
    return this._revision;
  }

  public get createdById(): string {
    return this._createdById;
  }

  public get updatedById(): string | null {
    return this._updatedById;
  }

  public get publishedById(): string | null {
    return this._publishedById;
  }

  public get createdAt(): Date {
    return cloneDate(this._createdAt);
  }

  public get updatedAt(): Date {
    return cloneDate(this._updatedAt);
  }

  public get publishedAt(): Date | null {
    return this._publishedAt ? cloneDate(this._publishedAt) : null;
  }

  public get archivedAt(): Date | null {
    return this._archivedAt ? cloneDate(this._archivedAt) : null;
  }
}
