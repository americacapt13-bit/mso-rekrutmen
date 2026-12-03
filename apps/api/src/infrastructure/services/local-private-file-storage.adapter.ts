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

function isContainedPath(canonicalRoot: string, candidatePath: string): boolean {
  const rel = path.relative(canonicalRoot, candidatePath);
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
 * - Uses create-exclusive (`wx`) writes, canonical `realpath` + `lstat` containment checks,
 *   partial-write cleanup, and idempotent safe deletion.
 */
@Injectable()
export class LocalPrivateFileStorageAdapter
  implements IFileStoragePort, OnModuleInit
{
  private readonly logger = new Logger(LocalPrivateFileStorageAdapter.name);
  private storageRoot: string | null = null;
  private uuidFactory: () => string = randomUUID;

  public static withCustomRoot(
    storageRoot: string,
    uuidFactory: () => string = randomUUID,
  ): LocalPrivateFileStorageAdapter {
    const adapter = new LocalPrivateFileStorageAdapter();
    adapter.storageRoot = resolveFileStorageRoot({
      FILE_STORAGE_ROOT: storageRoot,
    });
    adapter.uuidFactory = uuidFactory;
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
   * with restrictive POSIX permissions (0750) and verifies no symlink/junction escapes.
   */
  public async initializeDirectories(): Promise<void> {
    const root = this.getConfiguredRoot();
    const dirsToCreate = [
      root,
      path.join(root, 'quarantine'),
      path.join(root, 'quarantine', 'resumes'),
      path.join(root, 'clean'),
      path.join(root, 'clean', 'resumes'),
    ];

    for (const dir of dirsToCreate) {
      await fs.mkdir(dir, { recursive: true, mode: 0o750 });
    }

    const canonicalRoot = await this.assertSafeDirectory(root);
    for (const sub of [
      path.join(root, 'quarantine'),
      path.join(root, 'quarantine', 'resumes'),
      path.join(root, 'clean'),
      path.join(root, 'clean', 'resumes'),
    ]) {
      const canonicalSub = await this.assertSafeDirectory(sub);
      if (!isContainedPath(canonicalRoot, canonicalSub)) {
        throw new StorageContainmentException(
          'Storage subdirectory escaped the configured private storage root.',
        );
      }
    }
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

    try {
      handle = await fs.open(targetPath, 'wx', 0o640);
      fileCreatedByThisCall = true;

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
        try {
          await fs.unlink(targetPath);
        } catch {
          this.logger.warn(
            `Partial quarantine file cleanup failed for key ${storageKey}; manual/reaper recovery required.`,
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

  public async moveToClean(quarantineKey: string): Promise<string> {
    if (!quarantineKey.startsWith(`${QUARANTINE_RESUMES_PREFIX}/`)) {
      throw new StorageContainmentException(
        'Only keys under quarantine/resumes/ may be promoted to clean storage.',
      );
    }
    this.assertValidStorageKey(quarantineKey);
    await this.initializeDirectories();

    const sourcePath = await this.resolveContainedTargetPath(quarantineKey);
    const sourceStat = await fs.lstat(sourcePath);
    if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
      throw new StorageContainmentException(
        'Quarantine source is not a regular file.',
      );
    }

    const fileName = quarantineKey.slice(`${QUARANTINE_RESUMES_PREFIX}/`.length);
    const cleanKey = `${CLEAN_RESUMES_PREFIX}/${fileName}`;
    const destPath = await this.resolveContainedTargetPath(cleanKey);

    try {
      await fs.link(sourcePath, destPath);
      await fs.unlink(sourcePath);
      return cleanKey;
    } catch (error) {
      const errCode = (error as NodeJS.ErrnoException | undefined)?.code;
      if (errCode === 'EEXIST') {
        throw new StorageOperationException(
          'Destination clean storage key already exists.',
        );
      }
      throw new StorageOperationException(
        'Failed to move file from quarantine to clean storage.',
      );
    }
  }

  public async deleteFile(storageKey: string): Promise<void> {
    this.assertValidStorageKey(storageKey);
    const targetPath = await this.resolveContainedTargetPath(storageKey);

    try {
      const stat = await fs.lstat(targetPath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new StorageContainmentException(
          'Refusing to delete a non-file or symbolic link target.',
        );
      }
      await fs.unlink(targetPath);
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

    const stat = await fs.lstat(targetPath);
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

    const buf = await fs.readFile(targetPath);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  private assertValidStorageKey(storageKey: string): void {
    if (typeof storageKey !== 'string' || !SAFE_STORAGE_KEY_REGEX.test(storageKey)) {
      throw new StorageContainmentException(
        'Storage key failed strict relative path containment validation.',
      );
    }
  }

  private async assertSafeDirectory(dirPath: string): Promise<string> {
    const stat = await fs.lstat(dirPath);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new StorageContainmentException(
        'Storage directory component is a symbolic link or non-directory.',
      );
    }
    return fs.realpath(dirPath);
  }

  private async resolveContainedTargetPath(storageKey: string): Promise<string> {
    this.assertValidStorageKey(storageKey);

    const root = this.getConfiguredRoot();
    const canonicalRoot = await this.assertSafeDirectory(root);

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
