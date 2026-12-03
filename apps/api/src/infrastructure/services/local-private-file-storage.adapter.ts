import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  IFileStoragePort,
  StoredFileMetadata,
  StoreQuarantineFileInput,
} from '../../application/ports';
import { resolveFileStorageRoot } from '../../common/config/storage.config';
import { computeSha256Hex } from './file-checksum.util';
import { MAX_RESUME_SIZE_BYTES } from './resume-file.validator';

const QUARANTINE_RESUMES_PREFIX = 'quarantine/resumes';
const CLEAN_RESUMES_PREFIX = 'clean/resumes';

const SAFE_STORAGE_KEY_REGEX =
  /^(quarantine|clean)\/resumes\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|docx)$/;

const ALLOWED_EXTENSIONS = new Set(['pdf', 'docx']);

export class StorageContainmentException extends Error {
  public readonly code = 'STORAGE_CONTAINMENT_VIOLATION';

  constructor(message: string) {
    super(message);
    this.name = new.target.name;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class StorageOperationException extends Error {
  public readonly code = 'STORAGE_OPERATION_FAILED';

  constructor(message: string) {
    super(message);
    this.name = new.target.name;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface LocalStorageFsOps {
  readonly lstat: typeof fs.lstat;
  readonly realpath: typeof fs.realpath;
  readonly mkdir: typeof fs.mkdir;
  readonly open: typeof fs.open;
  readonly link: typeof fs.link;
  readonly unlink: typeof fs.unlink;
  readonly readFile: typeof fs.readFile;
}

const DEFAULT_FS_OPS: LocalStorageFsOps = {
  lstat: fs.lstat,
  realpath: fs.realpath,
  mkdir: fs.mkdir,
  open: fs.open,
  link: fs.link,
  unlink: fs.unlink,
  readFile: fs.readFile,
};

interface FileIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
}

function extractRegularFileIdentity(
  stat: {
    readonly dev: number | bigint;
    readonly ino: number | bigint;
    isSymbolicLink(): boolean;
    isFile(): boolean;
  } | null,
): FileIdentity | null {
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
    return null;
  }
  const dev = typeof stat.dev === 'bigint' ? stat.dev : BigInt(stat.dev);
  const ino = typeof stat.ino === 'bigint' ? stat.ino : BigInt(stat.ino);
  // Zero inode indicates filesystem/platform cannot provide reliable file identity
  if (ino <= 0n) {
    return null;
  }
  return { dev, ino };
}

function isSameFileIdentity(
  a: FileIdentity | null,
  b: FileIdentity | null,
): boolean {
  return a !== null && b !== null && a.dev === b.dev && a.ino === b.ino;
}

function buildAncestorChain(existingDirPath: string): string[] {
  const resolved = path.resolve(existingDirPath);
  const parsedRoot = path.parse(resolved).root;
  const rel = path.relative(parsedRoot, resolved);
  if (!rel) {
    return [parsedRoot];
  }
  const parts = rel.split(path.sep).filter((seg) => seg.length > 0);
  const chain: string[] = [];
  let current = parsedRoot;
  for (const part of parts) {
    current = path.join(current, part);
    chain.push(current);
  }
  return chain;
}

function normalizePathForCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isContainedPath(canonicalRoot: string, candidatePath: string): boolean {
  const rel = path.relative(
    normalizePathForCompare(canonicalRoot),
    normalizePathForCompare(candidatePath),
  );
  return (
    rel.length > 0 &&
    !rel.startsWith('..') &&
    !path.isAbsolute(rel)
  );
}

/**
 * Laravel-inspired private local filesystem storage adapter implementing `IFileStoragePort`.
 * - Default root: `<repository-root>/storage/app/private` (configurable via `FILE_STORAGE_ROOT`).
 * - Stores relative UUID-based storage keys (`quarantine/resumes/<uuid>.<ext>`).
 * - Validates nearest existing ancestors via `lstat` + `realpath` BEFORE creating missing
 *   directory segments one-by-one (no blind recursive `mkdir` through symlinks/junctions).
 * - Uses create-exclusive (`wx`) writes, canonical `realpath` + `lstat` containment checks,
 *   ownership-tracked partial-write/promotion compensation, and idempotent safe deletion.
 *
 * Residual TOCTOU note: Node.js `fs/promises` does not expose portable `openat`/`O_NOFOLLOW`
 * directory-descriptor syscalls across Windows and POSIX; therefore, directory validation
 * occurs before and after mutation and file creation uses `wx` exclusive creation, while
 * OS-level filesystem permissions remain an essential defense-in-depth layer.
 */
@Injectable()
export class LocalPrivateFileStorageAdapter
  implements IFileStoragePort, OnModuleInit
{
  private readonly logger = new Logger(LocalPrivateFileStorageAdapter.name);
  private storageRoot: string | null = null;
  private uuidFactory: () => string = randomUUID;
  private fsOps: LocalStorageFsOps = DEFAULT_FS_OPS;

  public static withCustomRoot(
    storageRoot: string,
    uuidFactory: () => string = randomUUID,
    fsOpsOverrides?: Partial<LocalStorageFsOps>,
  ): LocalPrivateFileStorageAdapter {
    const adapter = new LocalPrivateFileStorageAdapter();
    adapter.storageRoot = resolveFileStorageRoot({
      FILE_STORAGE_ROOT: storageRoot,
    });
    adapter.uuidFactory = uuidFactory;
    if (fsOpsOverrides) {
      adapter.fsOps = { ...DEFAULT_FS_OPS, ...fsOpsOverrides };
    }
    return adapter;
  }

  public getConfiguredRoot(): string {
    if (this.storageRoot === null) {
      this.storageRoot = resolveFileStorageRoot();
    }
    return this.storageRoot;
  }

  public async onModuleInit(): Promise<void> {
    await this.initializeDirectories();
  }

  /**
   * Idempotently initializes `<root>/quarantine/resumes` and `<root>/clean/resumes`
   * with restrictive POSIX permissions (0750).
   * Validates existing ancestors BEFORE creating any missing segments one-by-one,
   * rejecting symlinks, Windows junctions, non-directory components, and root escapes.
   */
  public async initializeDirectories(): Promise<void> {
    const root = this.getConfiguredRoot();

    // Re-validate root canonical configuration before any filesystem mutation
    resolveFileStorageRoot({ FILE_STORAGE_ROOT: root });

    const canonicalRoot = await this.ensureSafeDirectoryChain(root);

    const requiredRelativeChains: ReadonlyArray<readonly string[]> = [
      ['quarantine', 'resumes'],
      ['clean', 'resumes'],
    ];

    for (const segments of requiredRelativeChains) {
      let currentDir = canonicalRoot;
      for (const segment of segments) {
        const nextDir = path.join(currentDir, segment);
        currentDir = await this.ensureSafeChildDirectory(
          nextDir,
          canonicalRoot,
        );
      }
    }
  }

  private async ensureSafeDirectoryChain(targetDir: string): Promise<string> {
    const resolvedTarget = path.resolve(targetDir);
    const missingSegments: string[] = [];
    let cursor = resolvedTarget;

    // 1. Walk upward to locate the nearest existing ancestor WITHOUT mutating anything
    let foundExistingAncestor = false;
    for (let depth = 0; depth < 64; depth += 1) {
      try {
        const stat = await this.fsOps.lstat(cursor);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
          throw new StorageContainmentException(
            'Storage root or existing ancestor is a symbolic link, junction, or non-directory.',
          );
        }
        foundExistingAncestor = true;
        break;
      } catch (error) {
        if (error instanceof StorageContainmentException) {
          throw error;
        }
        const errCode = (error as NodeJS.ErrnoException | undefined)?.code;
        if (errCode === 'ENOENT') {
          const parent = path.dirname(cursor);
          if (parent === cursor) {
            throw new StorageContainmentException(
              'Unable to locate an existing safe ancestor for the private storage root.',
            );
          }
          missingSegments.push(path.basename(cursor));
          cursor = parent;
          continue;
        }
        throw new StorageOperationException(
          'Failed to inspect private storage directory ancestor.',
        );
      }
    }
    if (!foundExistingAncestor) {
      throw new StorageContainmentException(
        'Private storage root exceeds maximum ancestor resolution depth.',
      );
    }

    // 2. Validate EVERY existing ancestor component from filesystem root down to cursor (R-02)
    let currentCanonical = await this.assertEntireAncestorChainSafe(cursor);

    // 3. Create missing segments one-by-one (non-recursive) and revalidate each segment
    for (let i = missingSegments.length - 1; i >= 0; i -= 1) {
      const segment = missingSegments[i];
      if (!segment) {
        continue;
      }
      const nextDir = path.join(currentCanonical, segment);
      currentCanonical = await this.ensureSafeChildDirectory(
        nextDir,
        currentCanonical,
      );
    }

    // 4. Final post-creation identity verification
    return this.assertSafeDirectory(resolvedTarget);
  }

  private async ensureSafeChildDirectory(
    dirPath: string,
    expectedCanonicalParent: string,
  ): Promise<string> {
    // Check if it already exists BEFORE attempting mkdir
    try {
      const existingStat = await this.fsOps.lstat(dirPath);
      if (existingStat.isSymbolicLink() || !existingStat.isDirectory()) {
        throw new StorageContainmentException(
          'Storage directory component is a symbolic link, junction, or non-directory.',
        );
      }
      const canonicalExisting = await this.fsOps.realpath(dirPath);
      if (!isContainedPath(expectedCanonicalParent, canonicalExisting)) {
        throw new StorageContainmentException(
          'Storage subdirectory escaped the configured private storage root.',
        );
      }
      return canonicalExisting;
    } catch (error) {
      if (error instanceof StorageContainmentException) {
        throw error;
      }
      const errCode = (error as NodeJS.ErrnoException | undefined)?.code;
      if (errCode !== 'ENOENT') {
        throw new StorageOperationException(
          'Failed to inspect private storage subdirectory.',
        );
      }
    }

    // Create single directory level (non-recursive) — handle concurrent EEXIST safely
    try {
      await this.fsOps.mkdir(dirPath, { recursive: false, mode: 0o750 });
    } catch (error) {
      const errCode = (error as NodeJS.ErrnoException | undefined)?.code;
      if (errCode !== 'EEXIST') {
        throw new StorageOperationException(
          'Failed to create private storage subdirectory.',
        );
      }
    }

    // Revalidate created/concurrently-created directory identity and containment
    const canonicalCreated = await this.assertSafeDirectory(dirPath);
    if (!isContainedPath(expectedCanonicalParent, canonicalCreated)) {
      throw new StorageContainmentException(
        'Storage subdirectory escaped the configured private storage root.',
      );
    }
    return canonicalCreated;
  }

  public async saveToQuarantine(
    input: StoreQuarantineFileInput,
  ): Promise<StoredFileMetadata> {
    if (!(input.content instanceof Uint8Array)) {
      throw new StorageOperationException(
        'File content must be a Uint8Array.',
      );
    }
    if (
      input.content.byteLength === 0 ||
      input.content.byteLength > MAX_RESUME_SIZE_BYTES
    ) {
      throw new StorageOperationException(
        `File size must be between 1 and ${MAX_RESUME_SIZE_BYTES} bytes.`,
      );
    }

    const ext = (input.extension ?? '').trim().toLowerCase().replace(/^\./, '');
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      throw new StorageOperationException(
        'Unsupported storage extension; only pdf and docx are allowed.',
      );
    }

    await this.initializeDirectories();

    const fileId = this.uuidFactory().toLowerCase();
    const storageKey = `${QUARANTINE_RESUMES_PREFIX}/${fileId}.${ext}`;
    const targetPath = await this.resolveContainedTargetPath(storageKey);

    let handle: fs.FileHandle | null = null;
    let fileCreatedByThisCall = false;
    let createdFileIdentity: FileIdentity | null = null;

    try {
      handle = await this.fsOps.open(targetPath, 'wx', 0o640);
      fileCreatedByThisCall = true;
      try {
        const handleStat = await handle.stat({ bigint: true });
        createdFileIdentity = extractRegularFileIdentity(handleStat);
      } catch {
        createdFileIdentity = null;
      }

      let totalWritten = 0;
      while (totalWritten < input.content.byteLength) {
        const { bytesWritten } = await handle.write(
          input.content,
          totalWritten,
          input.content.byteLength - totalWritten,
          totalWritten,
        );
        if (bytesWritten <= 0) {
          throw new StorageOperationException(
            'Short write occurred while writing quarantined resume file.',
          );
        }
        totalWritten += bytesWritten;
      }

      if (totalWritten !== input.content.byteLength) {
        throw new StorageOperationException(
          'Written byte count did not match expected content length.',
        );
      }

      await handle.sync();
      await handle.close();
      handle = null;

      return {
        storageKey,
        sha256: computeSha256Hex(input.content),
        sizeBytes: totalWritten,
      };
    } catch (error) {
      if (handle !== null) {
        try {
          await handle.close();
        } catch {
          // Preserve primary write error
        }
      }
      if (fileCreatedByThisCall) {
        let canSafelyUnlink = false;
        if (createdFileIdentity !== null) {
          try {
            const currentStat = await this.fsOps.lstat(targetPath, {
              bigint: true,
            });
            const currentIdentity = extractRegularFileIdentity(currentStat);
            canSafelyUnlink = isSameFileIdentity(
              currentIdentity,
              createdFileIdentity,
            );
          } catch {
            canSafelyUnlink = false;
          }
        }

        if (canSafelyUnlink) {
          try {
            await this.fsOps.unlink(targetPath);
          } catch {
            this.logger.warn(
              `Partial quarantine file cleanup failed for key "${storageKey}"; manual/reaper recovery required.`,
            );
          }
        } else {
          this.logger.warn(
            `Skipped partial quarantine file cleanup for key "${storageKey}" because file identity could not be verified as owned by this operation; manual/reaper recovery required.`,
          );
        }
      }
      if (
        error instanceof StorageContainmentException ||
        error instanceof StorageOperationException
      ) {
        throw error;
      }
      const errCode = (error as NodeJS.ErrnoException | undefined)?.code;
      if (errCode === 'EEXIST') {
        throw new StorageOperationException(
          'Exclusive file creation collided with an existing storage key.',
        );
      }
      throw new StorageOperationException(
        'Failed to persist file into private quarantine storage.',
      );
    }
  }

  /**
   * Promotes a validated quarantine file to clean storage without overwriting an existing destination.
   * Ownership and failure contract:
   * - Uses atomic `link(source, dest)` (fails with `EEXIST` if destination already exists; never overwrites).
   * - Tracks `destCreatedByThisCall` so pre-existing destinations owned by other operations are NEVER unlinked.
   * - If `unlink(source)` fails after `dest` was created by this call:
   *   - Confirms `source` still exists via `lstat(source)` before compensating, so the only remaining valid file
   *     is NEVER deleted.
   *   - If `source` is confirmed present, unlinks only the newly created `dest`.
   *   - If `source` state is ambiguous or compensation fails, preserves the original error and logs a sanitized
   *     diagnostic (relative storage keys only; no absolute paths or candidate PII) for manual/reaper recovery.
   */
  public async moveToClean(quarantineKey: string): Promise<string> {
    if (!quarantineKey.startsWith(`${QUARANTINE_RESUMES_PREFIX}/`)) {
      throw new StorageContainmentException(
        'Only keys under quarantine/resumes/ may be promoted to clean storage.',
      );
    }
    this.assertValidStorageKey(quarantineKey);
    await this.initializeDirectories();

    const sourcePath = await this.resolveContainedTargetPath(quarantineKey);

    let sourceStat;
    try {
      sourceStat = await this.fsOps.lstat(sourcePath, { bigint: true });
    } catch (error) {
      const errCode = (error as NodeJS.ErrnoException | undefined)?.code;
      if (errCode === 'ENOENT') {
        throw new StorageOperationException(
          'Quarantine source file does not exist.',
        );
      }
      throw new StorageOperationException(
        'Failed to inspect quarantine source file.',
      );
    }

    if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
      throw new StorageContainmentException(
        'Quarantine source is not a regular file.',
      );
    }
    const originalSourceIdentity = extractRegularFileIdentity(sourceStat);

    const fileName = quarantineKey.slice(`${QUARANTINE_RESUMES_PREFIX}/`.length);
    const cleanKey = `${CLEAN_RESUMES_PREFIX}/${fileName}`;
    const destPath = await this.resolveContainedTargetPath(cleanKey);

    // Reject unsafe destination (e.g. symlink or directory already placed at destPath)
    try {
      const existingDestStat = await this.fsOps.lstat(destPath);
      if (existingDestStat.isSymbolicLink() || !existingDestStat.isFile()) {
        throw new StorageContainmentException(
          'Destination clean storage path is a symbolic link or non-file.',
        );
      }
      throw new StorageOperationException(
        'Destination clean storage key already exists.',
      );
    } catch (error) {
      if (
        error instanceof StorageContainmentException ||
        error instanceof StorageOperationException
      ) {
        throw error;
      }
      const errCode = (error as NodeJS.ErrnoException | undefined)?.code;
      if (errCode !== 'ENOENT') {
        throw new StorageOperationException(
          'Failed to inspect destination clean storage path.',
        );
      }
    }

    let destCreatedByThisCall = false;

    try {
      await this.fsOps.link(sourcePath, destPath);
      destCreatedByThisCall = true;
    } catch (error) {
      const errCode = (error as NodeJS.ErrnoException | undefined)?.code;
      if (errCode === 'EEXIST') {
        throw new StorageOperationException(
          'Destination clean storage key already exists.',
        );
      }
      throw new StorageOperationException(
        'Failed to create destination link in clean storage.',
      );
    }

    try {
      await this.fsOps.unlink(sourcePath);
      return cleanKey;
    } catch {
      const primaryError = new StorageOperationException(
        'Failed to remove quarantine source file after creating clean storage link.',
      );

      if (destCreatedByThisCall) {
        // Revalidate containment and verify BOTH source and destination file identities (dev + ino)
        // before compensating, so we NEVER delete a replacement file or the only remaining valid copy.
        let canSafelyCompensate = false;
        if (originalSourceIdentity !== null) {
          try {
            const revalidatedSource =
              await this.resolveContainedTargetPath(quarantineKey);
            const revalidatedDest =
              await this.resolveContainedTargetPath(cleanKey);
            const currentSourceStat = await this.fsOps.lstat(
              revalidatedSource,
              { bigint: true },
            );
            const currentDestStat = await this.fsOps.lstat(revalidatedDest, {
              bigint: true,
            });
            const currentSourceIdentity =
              extractRegularFileIdentity(currentSourceStat);
            const currentDestIdentity =
              extractRegularFileIdentity(currentDestStat);

            canSafelyCompensate =
              isSameFileIdentity(
                currentSourceIdentity,
                originalSourceIdentity,
              ) &&
              isSameFileIdentity(currentDestIdentity, originalSourceIdentity);
          } catch {
            canSafelyCompensate = false;
          }
        }

        if (canSafelyCompensate) {
          try {
            await this.fsOps.unlink(destPath);
          } catch {
            this.logger.warn(
              `Promotion compensation failed: unable to unlink newly created clean key "${cleanKey}" while quarantine key "${quarantineKey}" remains; manual reconciliation required.`,
            );
          }
        } else {
          this.logger.warn(
            `Ambiguous promotion outcome: file identity verification could not prove safe compensation for quarantine key "${quarantineKey}" and clean key "${cleanKey}"; preserving existing files to avoid data loss; manual reconciliation required.`,
          );
        }
      }

      throw primaryError;
    }
  }

  public async deleteFile(storageKey: string): Promise<void> {
    this.assertValidStorageKey(storageKey);
    const targetPath = await this.resolveContainedTargetPath(storageKey);

    try {
      const stat = await this.fsOps.lstat(targetPath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new StorageContainmentException(
          'Refusing to delete a non-file or symbolic link target.',
        );
      }
      await this.fsOps.unlink(targetPath);
    } catch (error) {
      if (error instanceof StorageContainmentException) {
        throw error;
      }
      const errCode = (error as NodeJS.ErrnoException | undefined)?.code;
      if (errCode === 'ENOENT') {
        return; // Idempotent repeated or missing-file cleanup
      }
      throw new StorageOperationException(
        'Failed to delete file from private storage.',
      );
    }
  }

  /**
   * Best-effort compensation cleanup for a file owned by the current operation.
   * Never masks the caller's original exception; emits sanitized operational diagnostics only.
   */
  public async safeCleanupOwnedFile(
    storageKey: string,
  ): Promise<{ readonly cleaned: boolean }> {
    try {
      await this.deleteFile(storageKey);
      return { cleaned: true };
    } catch {
      this.logger.warn(
        `Compensation cleanup failed for storage key "${SAFE_STORAGE_KEY_REGEX.test(storageKey) ? storageKey : '<invalid-key>'}"; orphan recovery required.`,
      );
      return { cleaned: false };
    }
  }

  public async readCleanFile(storageKey: string): Promise<Uint8Array> {
    if (!storageKey.startsWith(`${CLEAN_RESUMES_PREFIX}/`)) {
      throw new StorageContainmentException(
        'Only files under clean/resumes/ may be read via readCleanFile.',
      );
    }
    this.assertValidStorageKey(storageKey);
    const targetPath = await this.resolveContainedTargetPath(storageKey);

    const stat = await this.fsOps.lstat(targetPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new StorageContainmentException(
        'Refusing to read a symbolic link or non-regular file.',
      );
    }
    if (stat.size > MAX_RESUME_SIZE_BYTES) {
      throw new StorageOperationException(
        'Stored file exceeds maximum permitted resume size.',
      );
    }

    const buf = await this.fsOps.readFile(targetPath);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  private assertValidStorageKey(storageKey: string): void {
    if (typeof storageKey !== 'string' || !SAFE_STORAGE_KEY_REGEX.test(storageKey)) {
      throw new StorageContainmentException(
        'Storage key failed strict relative path containment validation.',
      );
    }
  }

  private async assertEntireAncestorChainSafe(
    existingDirPath: string,
  ): Promise<string> {
    const ancestorChain = buildAncestorChain(existingDirPath);
    for (const component of ancestorChain) {
      let componentStat;
      try {
        componentStat = await this.fsOps.lstat(component);
      } catch {
        throw new StorageOperationException(
          'Failed to inspect private storage directory ancestor chain.',
        );
      }
      if (componentStat.isSymbolicLink() || !componentStat.isDirectory()) {
        throw new StorageContainmentException(
          'Storage root ancestor chain contains a symbolic link, junction, or non-directory.',
        );
      }
    }
    let canonical: string;
    try {
      canonical = await this.fsOps.realpath(existingDirPath);
    } catch {
      throw new StorageOperationException(
        'Failed to resolve canonical path for private storage ancestor.',
      );
    }
    if (
      normalizePathForCompare(canonical) !==
      normalizePathForCompare(existingDirPath)
    ) {
      throw new StorageContainmentException(
        'Private storage ancestor resolved through a prohibited alias.',
      );
    }
    return canonical;
  }

  private async assertSafeDirectory(dirPath: string): Promise<string> {
    const stat = await this.fsOps.lstat(dirPath);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new StorageContainmentException(
        'Storage directory component is a symbolic link or non-directory.',
      );
    }
    return this.fsOps.realpath(dirPath);
  }

  private async resolveContainedTargetPath(storageKey: string): Promise<string> {
    this.assertValidStorageKey(storageKey);

    const root = this.getConfiguredRoot();
    const canonicalRoot = await this.assertEntireAncestorChainSafe(root);

    const [area, subFolder, fileName] = storageKey.split('/');
    if (!area || !subFolder || !fileName) {
      throw new StorageContainmentException(
        'Storage key failed strict relative path containment validation.',
      );
    }
    const areaDir = path.join(canonicalRoot, area);
    const canonicalArea = await this.assertSafeDirectory(areaDir);
    if (!isContainedPath(canonicalRoot, canonicalArea)) {
      throw new StorageContainmentException(
        'Storage area directory escaped the configured private storage root.',
      );
    }

    const subDir = path.join(canonicalArea, subFolder);
    const canonicalSub = await this.assertSafeDirectory(subDir);
    if (!isContainedPath(canonicalRoot, canonicalSub)) {
      throw new StorageContainmentException(
        'Storage resumes directory escaped the configured private storage root.',
      );
    }

    const targetPath = path.join(canonicalSub, fileName);
    if (!isContainedPath(canonicalSub, targetPath)) {
      throw new StorageContainmentException(
        'Resolved storage target escaped its parent directory.',
      );
    }

    return targetPath;
  }
}
