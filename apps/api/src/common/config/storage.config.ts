import * as fs from 'node:fs';
import * as path from 'node:path';

export const DEFAULT_RELATIVE_STORAGE_ROOT = path.join(
  'storage',
  'app',
  'private',
);

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Walks upward from `startDir` (defaulting to this module's directory, NOT `process.cwd()`)
 * to locate the monorepo root identified by `pnpm-workspace.yaml` and `package.json`.
 */
export function findMonorepoRoot(startDir: string = __dirname): string {
  let current = path.resolve(startDir);
  for (let depth = 0; depth < 12; depth += 1) {
    const hasWorkspace = fs.existsSync(
      path.join(current, 'pnpm-workspace.yaml'),
    );
    const hasPkg = fs.existsSync(path.join(current, 'package.json'));
    if (hasWorkspace && hasPkg) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  throw new Error(
    'Unable to locate RMS monorepo root (pnpm-workspace.yaml) for default storage root resolution.',
  );
}

function isWindowsDriveRelativePath(value: string): boolean {
  // Reject Windows drive-relative paths such as "C:foo" or "D:storage\private"
  return /^[a-zA-Z]:(?![\\/])/.test(value);
}

function normalizePathForCompare(p: string): string {
  const normalized = path.resolve(p);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isSameOrSubPath(parentDir: string, candidatePath: string): boolean {
  const parent = normalizePathForCompare(parentDir);
  const candidate = normalizePathForCompare(candidatePath);
  const rel = path.relative(parent, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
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

function assertEntireExistingAncestorChainSafeSync(existingPath: string): void {
  const chain = buildAncestorChain(existingPath);
  for (const component of chain) {
    const stat = fs.lstatSync(component);
    if (stat.isSymbolicLink()) {
      throw new Error(
        'FILE_STORAGE_ROOT ancestor chain contains a prohibited symbolic link or junction.',
      );
    }
    if (!stat.isDirectory()) {
      throw new Error(
        'FILE_STORAGE_ROOT ancestor chain contains a non-directory component.',
      );
    }
  }
}

function resolveCanonicalPathThroughNearestExistingAncestor(
  targetPath: string,
): { readonly canonicalPath: string; readonly targetExists: boolean } {
  const resolved = path.resolve(targetPath);
  const missingSegments: string[] = [];
  let cursor = resolved;

  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const stat = fs.lstatSync(cursor);
      if (missingSegments.length === 0) {
        if (stat.isSymbolicLink()) {
          throw new Error(
            'FILE_STORAGE_ROOT must not be a symbolic link or junction.',
          );
        }
        if (!stat.isDirectory()) {
          throw new Error(
            'FILE_STORAGE_ROOT must point to a directory, not a regular file.',
          );
        }
      } else {
        if (stat.isSymbolicLink()) {
          throw new Error(
            'FILE_STORAGE_ROOT nearest existing ancestor must not be a symbolic link or junction.',
          );
        }
        if (!stat.isDirectory()) {
          throw new Error(
            'FILE_STORAGE_ROOT ancestor component must be a directory.',
          );
        }
      }

      // Validate EVERY existing ancestor component from filesystem root down to cursor (R-02/R-03)
      assertEntireExistingAncestorChainSafeSync(cursor);

      const realAncestor = fs.realpathSync(cursor);
      if (
        normalizePathForCompare(realAncestor) !==
        normalizePathForCompare(cursor)
      ) {
        throw new Error(
          'FILE_STORAGE_ROOT ancestor chain resolves through a prohibited alias.',
        );
      }

      const canonicalPath =
        missingSegments.length === 0
          ? realAncestor
          : path.join(realAncestor, ...missingSegments.reverse());
      return {
        canonicalPath,
        targetExists: missingSegments.length === 0,
      };
    } catch (error) {
      const errCode = (error as NodeJS.ErrnoException | undefined)?.code;
      if (errCode !== 'ENOENT') {
        throw error;
      }
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        throw new Error(
          'Unable to locate an existing filesystem ancestor for FILE_STORAGE_ROOT.',
        );
      }
      missingSegments.push(path.basename(cursor));
      cursor = parent;
    }
  }
  throw new Error(
    'FILE_STORAGE_ROOT exceeds maximum ancestor resolution depth.',
  );
}

function resolveCanonicalReferenceDir(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  const missingSegments: string[] = [];
  let cursor = resolved;

  for (let depth = 0; depth < 64; depth += 1) {
    if (fs.existsSync(cursor)) {
      const realAncestor = fs.realpathSync(cursor);
      return missingSegments.length === 0
        ? realAncestor
        : path.join(realAncestor, ...missingSegments.reverse());
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return resolved;
    }
    missingSegments.push(path.basename(cursor));
    cursor = parent;
  }
  return resolved;
}

/**
 * Resolves the private local filesystem storage root deterministically.
 * - If `FILE_STORAGE_ROOT` is set, validates and resolves it (relative paths resolve against monorepo root).
 * - Otherwise defaults to `<repository-root>/storage/app/private`.
 * - Independent of `process.cwd()`, works consistently across API and worker workspaces.
 * - Performs both lexical and canonical (realpath via nearest existing ancestor) validation:
 *   rejects empty/control-char/UNC/drive-relative paths, filesystem roots, repository root,
 *   application workspace roots, public web directory, public web ancestors, and symlink aliases.
 * - Does NOT create directories at resolution/import time.
 */
export function resolveFileStorageRoot(
  env: NodeJS.ProcessEnv = process.env,
  monorepoRootOverride?: string,
): string {
  const repoRoot = monorepoRootOverride
    ? path.resolve(monorepoRootOverride)
    : findMonorepoRoot();

  const raw = env.FILE_STORAGE_ROOT;
  let resolvedRoot: string;

  if (raw !== undefined) {
    if (hasControlCharacters(raw)) {
      throw new Error(
        'FILE_STORAGE_ROOT contains invalid control characters or null bytes.',
      );
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      throw new Error(
        'FILE_STORAGE_ROOT cannot be empty or blank whitespace when defined.',
      );
    }
    if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
      throw new Error(
        'FILE_STORAGE_ROOT must not point to an untrusted UNC network path.',
      );
    }
    if (isWindowsDriveRelativePath(trimmed)) {
      throw new Error(
        'FILE_STORAGE_ROOT must not be a Windows drive-relative path.',
      );
    }
    resolvedRoot = path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(repoRoot, trimmed);
  } else {
    resolvedRoot = path.resolve(repoRoot, DEFAULT_RELATIVE_STORAGE_ROOT);
  }

  // Guard against filesystem root (e.g. "/" or "C:\")
  if (path.dirname(resolvedRoot) === resolvedRoot) {
    throw new Error('FILE_STORAGE_ROOT must not be a filesystem root directory.');
  }

  // Resolve canonical paths for target and forbidden repository/web locations
  const { canonicalPath: canonicalRoot } =
    resolveCanonicalPathThroughNearestExistingAncestor(resolvedRoot);

  if (path.dirname(canonicalRoot) === canonicalRoot) {
    throw new Error('FILE_STORAGE_ROOT must not resolve to a filesystem root directory.');
  }

  const canonicalRepoRoot = resolveCanonicalReferenceDir(repoRoot);
  const webPublicDir = path.resolve(repoRoot, 'apps', 'web', 'public');
  const canonicalWebPublicDir = resolveCanonicalReferenceDir(webPublicDir);

  // Reject storage roots inside OR containing the frontend public web directory (lexical & canonical)
  if (
    isSameOrSubPath(webPublicDir, resolvedRoot) ||
    isSameOrSubPath(canonicalWebPublicDir, canonicalRoot)
  ) {
    throw new Error(
      'FILE_STORAGE_ROOT must not reside inside the public frontend web directory.',
    );
  }
  if (
    isSameOrSubPath(resolvedRoot, webPublicDir) ||
    isSameOrSubPath(canonicalRoot, canonicalWebPublicDir)
  ) {
    throw new Error(
      'FILE_STORAGE_ROOT must not be an ancestor containing the public frontend web directory.',
    );
  }

  // Reject repository root and broad application/workspace roots
  const forbiddenExactDirs = [
    repoRoot,
    path.resolve(repoRoot, 'apps'),
    path.resolve(repoRoot, 'apps', 'api'),
    path.resolve(repoRoot, 'apps', 'web'),
    path.resolve(repoRoot, 'apps', 'worker'),
    path.resolve(repoRoot, 'packages'),
    path.resolve(repoRoot, 'docs'),
  ];

  const normalizedResolved = normalizePathForCompare(resolvedRoot);
  const normalizedCanonical = normalizePathForCompare(canonicalRoot);

  for (const forbidden of forbiddenExactDirs) {
    const canonicalForbidden = resolveCanonicalReferenceDir(forbidden);
    if (
      normalizedResolved === normalizePathForCompare(forbidden) ||
      normalizedCanonical === normalizePathForCompare(canonicalForbidden)
    ) {
      throw new Error(
        'FILE_STORAGE_ROOT must point to a dedicated private storage directory, not the repository or workspace root.',
      );
    }
  }

  // Also ensure canonicalRoot is not equal to canonicalRepoRoot
  if (normalizedCanonical === normalizePathForCompare(canonicalRepoRoot)) {
    throw new Error(
      'FILE_STORAGE_ROOT must not resolve to the repository root directory.',
    );
  }

  return resolvedRoot;
}
