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

/**
 * Resolves the private local filesystem storage root deterministically.
 * - If `FILE_STORAGE_ROOT` is set, validates and resolves it (relative paths resolve against monorepo root).
 * - Otherwise defaults to `<repository-root>/storage/app/private`.
 * - Independent of `process.cwd()`, works consistently across API and worker workspaces.
 * - Fails closed on empty, control-character, or unsafe public-web-root configurations.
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
    if (trimmed.startsWith('\\\\')) {
      throw new Error(
        'FILE_STORAGE_ROOT must not point to an untrusted UNC network path.',
      );
    }
    resolvedRoot = path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(repoRoot, trimmed);
  } else {
    resolvedRoot = path.resolve(repoRoot, DEFAULT_RELATIVE_STORAGE_ROOT);
  }

  // Guard against accidental configuration inside frontend public web directory
  const webPublicDir = path.resolve(repoRoot, 'apps', 'web', 'public');
  const relToWebPublic = path.relative(webPublicDir, resolvedRoot);
  if (
    relToWebPublic === '' ||
    (!relToWebPublic.startsWith('..') && !path.isAbsolute(relToWebPublic))
  ) {
    throw new Error(
      'FILE_STORAGE_ROOT must not reside inside the public frontend web directory.',
    );
  }

  // Guard against filesystem root (e.g. "/" or "C:\")
  if (path.dirname(resolvedRoot) === resolvedRoot) {
    throw new Error('FILE_STORAGE_ROOT must not be a filesystem root directory.');
  }

  return resolvedRoot;
}
