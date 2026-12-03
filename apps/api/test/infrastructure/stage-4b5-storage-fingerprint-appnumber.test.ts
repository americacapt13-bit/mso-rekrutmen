import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { ApplicationNumber } from '../../src/modules/application/domain';
import {
  DEFAULT_RELATIVE_STORAGE_ROOT,
  findMonorepoRoot,
  resolveFileStorageRoot,
} from '../../src/common/config/storage.config';
import {
  APPROVED_RESUME_MIME_TYPES,
  canonicalizeRfc8785,
  computeSha256Hex,
  CryptoApplicationNumberGenerator,
  LocalPrivateFileStorageAdapter,
  MAX_DOCX_ENTRY_COUNT,
  MAX_RESUME_SIZE_BYTES,
  ResumeFileValidationException,
  ResumeFileValidator,
  Rfc8785RequestFingerprintService,
  sanitizeOriginalFilename,
  StorageContainmentException,
  StorageOperationException,
} from '../../src/infrastructure/services';

interface ZipEntrySpec {
  readonly name: string | Buffer;
  readonly content: Buffer;
  readonly compress?: boolean;
  readonly flags?: number;
  readonly localFlags?: number;
  readonly localMethod?: number;
  readonly localName?: string | Buffer;
  readonly localCrc32?: number;
  readonly localCompressedSize?: number;
  readonly localUncompressedSize?: number;
  readonly declaredUncompressedSize?: number;
  readonly overrideCrc32?: number;
  readonly externalFileAttributes?: number;
  readonly useDataDescriptor?: boolean;
  readonly dataDescriptorMode?: 'signed' | 'unsigned' | 'truncated';
  readonly ddCrc32?: number;
  readonly ddCompressedSize?: number;
  readonly ddUncompressedSize?: number;
  readonly rawCompressedPayload?: Buffer;
}

/**
 * Builds a minimal, spec-compliant (or intentionally mutated) ZIP archive in memory for deterministic DOCX testing.
 */
function buildZipBuffer(entries: readonly ZipEntrySpec[]): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.isBuffer(entry.name)
      ? entry.name
      : Buffer.from(entry.name, 'utf8');
    const localNameBuf =
      entry.localName !== undefined
        ? Buffer.isBuffer(entry.localName)
          ? entry.localName
          : Buffer.from(entry.localName, 'utf8')
        : nameBuf;
    const useDeflate = entry.compress ?? true;
    const method = useDeflate ? 8 : 0;
    const localMethod = entry.localMethod ?? method;
    const payload =
      entry.rawCompressedPayload ??
      (useDeflate ? deflateRawSync(entry.content) : entry.content);
    const checksum = entry.overrideCrc32 ?? crc32(entry.content);
    const uncompressedSize =
      entry.declaredUncompressedSize ?? entry.content.length;
    const hasDd =
      entry.useDataDescriptor === true || entry.dataDescriptorMode !== undefined;
    const baseFlags = (entry.flags ?? 0) | (hasDd ? 0x0008 : 0);
    const localFlags = entry.localFlags ?? baseFlags;
    const externalAttr = entry.externalFileAttributes ?? 0;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(localFlags, 6);
    localHeader.writeUInt16LE(localMethod, 8);
    localHeader.writeUInt32LE(
      entry.localCrc32 ?? (hasDd ? 0 : checksum),
      14,
    );
    localHeader.writeUInt32LE(
      entry.localCompressedSize ?? (hasDd ? 0 : payload.length),
      18,
    );
    localHeader.writeUInt32LE(
      entry.localUncompressedSize ?? (hasDd ? 0 : uncompressedSize),
      22,
    );
    localHeader.writeUInt16LE(localNameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const partsForEntry: Buffer[] = [localHeader, localNameBuf, payload];
    if (hasDd) {
      const ddMode = entry.dataDescriptorMode ?? 'signed';
      const ddCrc = entry.ddCrc32 ?? checksum;
      const ddComp = entry.ddCompressedSize ?? payload.length;
      const ddUncomp = entry.ddUncompressedSize ?? uncompressedSize;
      if (ddMode === 'signed') {
        const dd = Buffer.alloc(16);
        dd.writeUInt32LE(0x08074b50, 0);
        dd.writeUInt32LE(ddCrc, 4);
        dd.writeUInt32LE(ddComp, 8);
        dd.writeUInt32LE(ddUncomp, 12);
        partsForEntry.push(dd);
      } else if (ddMode === 'unsigned') {
        const dd = Buffer.alloc(12);
        dd.writeUInt32LE(ddCrc, 0);
        dd.writeUInt32LE(ddComp, 4);
        dd.writeUInt32LE(ddUncomp, 8);
        partsForEntry.push(dd);
      } else {
        // Truncated data descriptor (only 6 bytes)
        const dd = Buffer.alloc(6);
        dd.writeUInt32LE(0x08074b50, 0);
        partsForEntry.push(dd);
      }
    }
    localParts.push(...partsForEntry);

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(3 << 8 | 20, 4); // version made by: Unix (3)
    cdHeader.writeUInt16LE(20, 6);
    cdHeader.writeUInt16LE(baseFlags, 8);
    cdHeader.writeUInt16LE(method, 10);
    cdHeader.writeUInt32LE(checksum, 16);
    cdHeader.writeUInt32LE(payload.length, 20);
    cdHeader.writeUInt32LE(uncompressedSize, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt16LE(0, 30);
    cdHeader.writeUInt16LE(0, 32);
    cdHeader.writeUInt16LE(0, 34);
    cdHeader.writeUInt16LE(0, 36);
    cdHeader.writeUInt32LE(externalAttr, 38);
    cdHeader.writeUInt32LE(offset, 42);

    cdParts.push(cdHeader, nameBuf);
    offset += partsForEntry.reduce((sum, b) => sum + b.length, 0);
  }

  const cdBuffer = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuffer, eocd]);
}

function buildValidDocxBuffer(overrides?: {
  contentTypes?: string;
  rels?: string;
  documentXml?: string;
  extraEntries?: ZipEntrySpec[];
}): Buffer {
  const contentTypes =
    overrides?.contentTypes ??
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>';

  const rels =
    overrides?.rels ??
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>';

  const documentXml =
    overrides?.documentXml ??
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:body><w:p><w:r><w:t>Resume Content</w:t></w:r></w:p></w:body>' +
      '</w:document>';

  return buildZipBuffer([
    { name: '[Content_Types].xml', content: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', content: Buffer.from(rels, 'utf8') },
    { name: 'word/document.xml', content: Buffer.from(documentXml, 'utf8') },
    ...(overrides?.extraEntries ?? []),
  ]);
}

describe('Stage 4B.5 — Private Local Storage, File Validation, Request Fingerprint & Application Number', () => {
  const tempPrefix = `rms-stage4b5-test-${randomBytes(4).toString('hex')}`;
  let tempTestRoot: string;

  before(async () => {
    tempTestRoot = await fs.mkdtemp(path.join(os.tmpdir(), `${tempPrefix}-`));
  });

  after(async () => {
    if (tempTestRoot && path.basename(tempTestRoot).startsWith(tempPrefix)) {
      await fs.rm(tempTestRoot, { recursive: true, force: true });
      await assert.rejects(() => fs.stat(tempTestRoot));
    }
  });

  describe('A. Storage Configuration & Directory Initialization', () => {
    it('should resolve default monorepo-relative root consistently regardless of cwd and support explicit FILE_STORAGE_ROOT', () => {
      const repoRoot = findMonorepoRoot();
      const expectedDefault = path.resolve(
        repoRoot,
        DEFAULT_RELATIVE_STORAGE_ROOT,
      );

      assert.strictEqual(resolveFileStorageRoot({}), expectedDefault);
      assert.strictEqual(
        resolveFileStorageRoot({ FILE_STORAGE_ROOT: 'storage/custom-private' }),
        path.resolve(repoRoot, 'storage/custom-private'),
      );
      assert.strictEqual(
        resolveFileStorageRoot({ FILE_STORAGE_ROOT: tempTestRoot }),
        path.resolve(tempTestRoot),
      );
    });

    it('should reject invalid, empty, control-char, UNC, drive-relative, public web root/ancestor, workspace root, and filesystem root configurations', async () => {
      const repoRoot = findMonorepoRoot();
      assert.throws(() => resolveFileStorageRoot({ FILE_STORAGE_ROOT: '' }));
      assert.throws(() => resolveFileStorageRoot({ FILE_STORAGE_ROOT: '   ' }));
      assert.throws(() =>
        resolveFileStorageRoot({ FILE_STORAGE_ROOT: 'bad\0path' }),
      );
      assert.throws(() =>
        resolveFileStorageRoot({ FILE_STORAGE_ROOT: 'bad\npath' }),
      );
      assert.throws(() =>
        resolveFileStorageRoot({ FILE_STORAGE_ROOT: '\\\\server\\share\\dir' }),
      );
      assert.throws(() =>
        resolveFileStorageRoot({ FILE_STORAGE_ROOT: '//server/share/dir' }),
      );
      // Windows drive-relative path rejection (R-03)
      assert.throws(() =>
        resolveFileStorageRoot({ FILE_STORAGE_ROOT: 'C:relative\\storage' }),
      );
      // Public web directory and subpaths
      assert.throws(() =>
        resolveFileStorageRoot({
          FILE_STORAGE_ROOT: path.join(repoRoot, 'apps', 'web', 'public'),
        }),
      );
      assert.throws(() =>
        resolveFileStorageRoot({
          FILE_STORAGE_ROOT: path.join(repoRoot, 'apps', 'web', 'public', 'cv'),
        }),
      );
      // Public web ancestors and repository / workspace roots (R-03)
      assert.throws(() =>
        resolveFileStorageRoot({ FILE_STORAGE_ROOT: repoRoot }),
      );
      assert.throws(() =>
        resolveFileStorageRoot({ FILE_STORAGE_ROOT: path.join(repoRoot, 'apps') }),
      );
      assert.throws(() =>
        resolveFileStorageRoot({
          FILE_STORAGE_ROOT: path.join(repoRoot, 'apps', 'web'),
        }),
      );
      assert.throws(() =>
        resolveFileStorageRoot({
          FILE_STORAGE_ROOT: path.join(repoRoot, 'apps', 'api'),
        }),
      );
      assert.throws(() =>
        resolveFileStorageRoot({
          FILE_STORAGE_ROOT: path.join(repoRoot, 'apps', 'worker'),
        }),
      );
      assert.throws(() =>
        resolveFileStorageRoot({
          FILE_STORAGE_ROOT: path.join(repoRoot, 'packages'),
        }),
      );
      assert.throws(() =>
        resolveFileStorageRoot({
          FILE_STORAGE_ROOT: path.parse(tempTestRoot).root,
        }),
      );

      // Canonical public directory alias rejection via real junction/symlink (R-03)
      const webPublicDir = path.join(repoRoot, 'apps', 'web', 'public');
      const webPublicExists = await fs
        .stat(webPublicDir)
        .then(() => true)
        .catch(() => false);
      if (webPublicExists) {
        const publicAliasLink = path.join(tempTestRoot, 'alias-to-web-public');
        await fs.symlink(
          webPublicDir,
          publicAliasLink,
          process.platform === 'win32' ? 'junction' : 'dir',
        );
        assert.throws(() =>
          resolveFileStorageRoot({ FILE_STORAGE_ROOT: publicAliasLink }),
        );
        assert.throws(() =>
          resolveFileStorageRoot({
            FILE_STORAGE_ROOT: path.join(publicAliasLink, 'nested-private'),
          }),
        );
      }

      // Unsafe parent symlink/junction rejection (R-03)
      const realTarget = path.join(tempTestRoot, 'real-parent-target');
      await fs.mkdir(realTarget, { recursive: true });
      const parentLink = path.join(tempTestRoot, 'symlink-parent');
      await fs.symlink(
        realTarget,
        parentLink,
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      assert.throws(() =>
        resolveFileStorageRoot({
          FILE_STORAGE_ROOT: path.join(parentLink, 'child-storage'),
        }),
      );

      // Missing safe directory resolution must NOT create directories at resolution time (R-03)
      const nonExistentSafe = path.join(tempTestRoot, 'not-yet-created-root');
      assert.strictEqual(
        resolveFileStorageRoot({ FILE_STORAGE_ROOT: nonExistentSafe }),
        path.resolve(nonExistentSafe),
      );
      await assert.rejects(() => fs.stat(nonExistentSafe));

      // Working-directory independence check (R-03)
      const originalCwd = process.cwd();
      try {
        process.chdir(tempTestRoot);
        assert.strictEqual(
          resolveFileStorageRoot({}),
          path.resolve(repoRoot, DEFAULT_RELATIVE_STORAGE_ROOT),
        );
      } finally {
        process.chdir(originalCwd);
      }
    });

    it('should initialize quarantine/resumes and clean/resumes idempotently and safely under concurrency', async () => {
      const root = path.join(tempTestRoot, 'init-concurrent');
      const adapter = LocalPrivateFileStorageAdapter.withCustomRoot(root);

      await Promise.all([
        adapter.initializeDirectories(),
        adapter.initializeDirectories(),
        adapter.initializeDirectories(),
      ]);

      // Repeated sequential initialization remains idempotent
      await adapter.initializeDirectories();

      const qStat = await fs.stat(path.join(root, 'quarantine', 'resumes'));
      const cStat = await fs.stat(path.join(root, 'clean', 'resumes'));
      assert.strictEqual(qStat.isDirectory(), true);
      assert.strictEqual(cStat.isDirectory(), true);
    });

    it('should reject symlink/junction roots, parents, subdirectories, non-directory components, and inaccessible directories BEFORE creating any descendants (R-02)', async () => {
      const outsideTarget = path.join(tempTestRoot, 'r02-outside-target');
      await fs.mkdir(outsideTarget, { recursive: true });
      const sentinelFile = path.join(outsideTarget, 'sentinel.txt');
      await fs.writeFile(sentinelFile, 'UNMODIFIED_SENTINEL', 'utf8');

      const linkType = process.platform === 'win32' ? 'junction' : 'dir';

      // 1. Root itself is a junction/symlink -> rejected with zero child directories created outside
      const rootLink = path.join(tempTestRoot, 'r02-root-link');
      await fs.symlink(outsideTarget, rootLink, linkType);
      assert.throws(() =>
        LocalPrivateFileStorageAdapter.withCustomRoot(rootLink),
      );
      await assert.rejects(() => fs.stat(path.join(outsideTarget, 'quarantine')));

      // 2. Parent directory is a junction/symlink -> rejected with zero child directories created outside
      const parentLink = path.join(tempTestRoot, 'r02-parent-link');
      await fs.symlink(outsideTarget, parentLink, linkType);
      assert.throws(() =>
        LocalPrivateFileStorageAdapter.withCustomRoot(
          path.join(parentLink, 'child-root'),
        ),
      );
      await assert.rejects(() => fs.stat(path.join(outsideTarget, 'child-root')));

      // 3. quarantine directory is a junction/symlink -> rejected BEFORE creating quarantine/resumes outside!
      const qLinkRoot = path.join(tempTestRoot, 'r02-quarantine-link-root');
      await fs.mkdir(qLinkRoot, { recursive: true });
      await fs.symlink(
        outsideTarget,
        path.join(qLinkRoot, 'quarantine'),
        linkType,
      );
      const qLinkAdapter =
        LocalPrivateFileStorageAdapter.withCustomRoot(qLinkRoot);
      await assert.rejects(
        () => qLinkAdapter.initializeDirectories(),
        StorageContainmentException,
      );
      // Verify NO 'resumes' directory was created inside outsideTarget!
      await assert.rejects(() => fs.stat(path.join(outsideTarget, 'resumes')));

      // 4. clean directory is a junction/symlink -> rejected BEFORE creating clean/resumes outside!
      const cLinkRoot = path.join(tempTestRoot, 'r02-clean-link-root');
      await fs.mkdir(cLinkRoot, { recursive: true });
      await fs.symlink(outsideTarget, path.join(cLinkRoot, 'clean'), linkType);
      const cLinkAdapter =
        LocalPrivateFileStorageAdapter.withCustomRoot(cLinkRoot);
      await assert.rejects(
        () => cLinkAdapter.initializeDirectories(),
        StorageContainmentException,
      );
      await assert.rejects(() => fs.stat(path.join(outsideTarget, 'resumes')));

      // 5. clean/resumes is a junction/symlink -> rejected
      const crLinkRoot = path.join(tempTestRoot, 'r02-clean-resumes-link-root');
      await fs.mkdir(path.join(crLinkRoot, 'clean'), { recursive: true });
      await fs.symlink(
        outsideTarget,
        path.join(crLinkRoot, 'clean', 'resumes'),
        linkType,
      );
      const crLinkAdapter =
        LocalPrivateFileStorageAdapter.withCustomRoot(crLinkRoot);
      await assert.rejects(
        () => crLinkAdapter.initializeDirectories(),
        StorageContainmentException,
      );

      // 6. Existing non-directory component (regular file at 'quarantine') -> rejected
      const nonDirRoot = path.join(tempTestRoot, 'r02-nondir-root');
      await fs.mkdir(nonDirRoot, { recursive: true });
      await fs.writeFile(
        path.join(nonDirRoot, 'quarantine'),
        'regular-file',
        'utf8',
      );
      const nonDirAdapter =
        LocalPrivateFileStorageAdapter.withCustomRoot(nonDirRoot);
      await assert.rejects(
        () => nonDirAdapter.initializeDirectories(),
        StorageContainmentException,
      );

      // 7. Inaccessible directory (fault-injected EACCES on mkdir) -> fails closed
      const inaccessibleRoot = path.join(tempTestRoot, 'r02-inaccessible-root');
      const eaccesAdapter = LocalPrivateFileStorageAdapter.withCustomRoot(
        inaccessibleRoot,
        randomUUID,
        {
          mkdir: (async () => {
            const err = new Error('EACCES') as NodeJS.ErrnoException;
            err.code = 'EACCES';
            throw err;
          }) as typeof fs.mkdir,
        },
      );
      await assert.rejects(
        () => eaccesAdapter.initializeDirectories(),
        StorageOperationException,
      );

      // Sentinel file outside root remains completely untouched
      assert.strictEqual(
        await fs.readFile(sentinelFile, 'utf8'),
        'UNMODIFIED_SENTINEL',
      );
    });

    it('should reject higher-ancestor junction/symlink even when the nearest existing directory is a normal directory (R-02/R-03)', async () => {
      const externalTarget = path.join(tempTestRoot, 'r02-higher-external');
      const normalDescendant = path.join(externalTarget, 'existing-normal-dir');
      await fs.mkdir(normalDescendant, { recursive: true });
      const sentinel = path.join(normalDescendant, 'sentinel.txt');
      await fs.writeFile(sentinel, 'HIGHER_ANCESTOR_SENTINEL', 'utf8');

      const authorizedParent = path.join(tempTestRoot, 'r02-higher-auth-parent');
      await fs.mkdir(authorizedParent, { recursive: true });
      const higherAlias = path.join(authorizedParent, 'alias-to-external');
      await fs.symlink(
        externalTarget,
        higherAlias,
        process.platform === 'win32' ? 'junction' : 'dir',
      );

      // Missing root below higher ancestor junction -> rejected at config resolution with zero side effects
      const missingBelowAlias = path.join(
        higherAlias,
        'existing-normal-dir',
        'missing-storage-root',
      );
      assert.throws(() =>
        resolveFileStorageRoot({ FILE_STORAGE_ROOT: missingBelowAlias }),
      );
      await assert.rejects(() =>
        fs.stat(path.join(normalDescendant, 'missing-storage-root')),
      );

      // Existing normal root below higher ancestor junction -> also rejected!
      const existingBelowAlias = path.join(higherAlias, 'existing-normal-dir');
      assert.throws(() =>
        resolveFileStorageRoot({ FILE_STORAGE_ROOT: existingBelowAlias }),
      );

      assert.strictEqual(
        await fs.readFile(sentinel, 'utf8'),
        'HIGHER_ANCESTOR_SENTINEL',
      );
    });
  });

  describe('B. Resume File Validation (PDF, DOCX via yauzl + fast-xml-parser, Size, Archive Limits, Filename)', () => {
    const validator = new ResumeFileValidator();
    const validateDocx = (content: Uint8Array) =>
      validator.validate({
        content,
        originalFilename: 'resume.docx',
        declaredMimeType: APPROVED_RESUME_MIME_TYPES.docx,
      });

    it('should accept valid PDF, exact 5 MiB PDF, and valid representative DOCX with PENDING initial scan status without mutating bytes', async () => {
      const validPdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
      const resPdf = await validator.validate({
        content: validPdf,
        originalFilename: '  Jane_Doe_CV.pdf  ',
        declaredMimeType: APPROVED_RESUME_MIME_TYPES.pdf,
      });
      assert.strictEqual(resPdf.extension, 'pdf');
      assert.strictEqual(resPdf.sanitizedFilename, 'Jane_Doe_CV.pdf');
      assert.strictEqual(resPdf.sizeBytes, validPdf.length);
      assert.strictEqual(resPdf.sha256, computeSha256Hex(validPdf));
      assert.strictEqual(resPdf.initialScanStatus, 'PENDING');

      const exactMaxPdf = Buffer.alloc(MAX_RESUME_SIZE_BYTES, 0x20);
      Buffer.from('%PDF-1.4\n').copy(exactMaxPdf, 0);
      const resMax = await validator.validate({
        content: exactMaxPdf,
        originalFilename: 'max.pdf',
        declaredMimeType: APPROVED_RESUME_MIME_TYPES.pdf,
      });
      assert.strictEqual(resMax.sizeBytes, MAX_RESUME_SIZE_BYTES);

      const validDocx = buildValidDocxBuffer();
      const beforeHex = computeSha256Hex(validDocx);
      const resDocx = await validateDocx(validDocx);
      assert.strictEqual(resDocx.extension, 'docx');
      assert.strictEqual(resDocx.initialScanStatus, 'PENDING');
      assert.strictEqual(computeSha256Hex(validDocx), beforeHex);
    });

    it('should accept DOCX with default WordprocessingML namespace, stored/deflated entries, data descriptors, and UTF-8/UTF-16LE BOM', async () => {
      const defaultNsDoc =
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<document xmlns="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        '<body><p><r><t>Default Namespace</t></r></p></body>' +
        '</document>';
      const defaultNsDocx = buildValidDocxBuffer({ documentXml: defaultNsDoc });
      const resDefault = await validateDocx(defaultNsDocx);
      assert.strictEqual(resDefault.extension, 'docx');

      // Stored + data descriptor + UTF-16LE BOM document.xml
      const utf16Xml = Buffer.concat([
        Buffer.from([0xff, 0xfe]),
        Buffer.from(
          '<?xml version="1.0" encoding="UTF-16"?>' +
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>',
          'utf16le',
        ),
      ]);
      const ddDocx = buildZipBuffer([
        {
          name: '[Content_Types].xml',
          content: Buffer.from(
            '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
            'utf8',
          ),
          compress: false,
        },
        {
          name: '_rels/.rels',
          content: Buffer.from(
            '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
            'utf8',
          ),
          compress: true,
          useDataDescriptor: true,
        },
        {
          name: 'word/document.xml',
          content: utf16Xml,
          compress: true,
          useDataDescriptor: true,
        },
      ]);
      const resDd = await validateDocx(ddDocx);
      assert.strictEqual(resDd.extension, 'docx');
    });

    it('should reject empty, oversized (5 MiB + 1), unsupported extension, MIME mismatch, and invalid PDF signature', async () => {
      await assert.rejects(
        () =>
          validator.validate({
            content: new Uint8Array(0),
            originalFilename: 'empty.pdf',
            declaredMimeType: APPROVED_RESUME_MIME_TYPES.pdf,
          }),
        (err: unknown) =>
          err instanceof ResumeFileValidationException && err.code === 'FILE_EMPTY',
      );

      const oversized = Buffer.alloc(MAX_RESUME_SIZE_BYTES + 1, 0x20);
      Buffer.from('%PDF-1.7\n').copy(oversized, 0);
      await assert.rejects(
        () =>
          validator.validate({
            content: oversized,
            originalFilename: 'over.pdf',
            declaredMimeType: APPROVED_RESUME_MIME_TYPES.pdf,
          }),
        (err: unknown) =>
          err instanceof ResumeFileValidationException &&
          err.code === 'FILE_TOO_LARGE',
      );

      await assert.rejects(
        () =>
          validator.validate({
            content: Buffer.from('%PDF-1.7\n'),
            originalFilename: 'script.exe',
            declaredMimeType: 'application/octet-stream',
          }),
        (err: unknown) =>
          err instanceof ResumeFileValidationException &&
          err.code === 'UNSUPPORTED_FILE_TYPE',
      );

      await assert.rejects(
        () =>
          validator.validate({
            content: Buffer.from('%PDF-1.7\n'),
            originalFilename: 'cv.pdf',
            declaredMimeType: APPROVED_RESUME_MIME_TYPES.docx,
          }),
        (err: unknown) =>
          err instanceof ResumeFileValidationException &&
          err.code === 'MIME_TYPE_MISMATCH',
      );

      await assert.rejects(
        () =>
          validator.validate({
            content: Buffer.from('NOT A PDF FILE CONTENT'),
            originalFilename: 'fake.pdf',
            declaredMimeType: APPROVED_RESUME_MIME_TYPES.pdf,
          }),
        (err: unknown) =>
          err instanceof ResumeFileValidationException &&
          err.code === 'INVALID_PDF_SIGNATURE',
      );
    });

    it('should reject malformed ZIP containers, central/local mismatches, bad CRC32 on non-mandatory entries, symlinks, invalid UTF-8 names, and encryption (R-01)', async () => {
      // Generic ZIP disguised as DOCX
      await assert.rejects(
        () =>
          validateDocx(
            buildZipBuffer([
              { name: 'hello.txt', content: Buffer.from('hello world') },
            ]),
          ),
        ResumeFileValidationException,
      );

      // Truncated/corrupted ZIP
      await assert.rejects(
        () => validateDocx(Buffer.from('PK\x03\x04corrupted-bytes')),
        ResumeFileValidationException,
      );

      // Corrupted CRC32 on a non-mandatory entry (proves ALL entries are verified!)
      const badNonMandatoryCrc = buildValidDocxBuffer({
        extraEntries: [
          {
            name: 'word/styles.xml',
            content: Buffer.from('<styles/>'),
            overrideCrc32: 0xdeadbeef,
          },
        ],
      });
      await assert.rejects(
        () => validateDocx(badNonMandatoryCrc),
        ResumeFileValidationException,
      );

      // Central vs local filename mismatch
      const nameMismatch = buildValidDocxBuffer({
        extraEntries: [
          {
            name: 'word/extra.xml',
            localName: 'word/other.xml',
            content: Buffer.from('<x/>'),
          },
        ],
      });
      await assert.rejects(
        () => validateDocx(nameMismatch),
        ResumeFileValidationException,
      );

      // Local vs central compression method mismatch
      const methodMismatch = buildValidDocxBuffer({
        extraEntries: [
          {
            name: 'word/extra.xml',
            content: Buffer.from('<x/>'),
            compress: true,
            localMethod: 0,
          },
        ],
      });
      await assert.rejects(
        () => validateDocx(methodMismatch),
        ResumeFileValidationException,
      );

      // Encrypted entry (bit 0 = 0x0001)
      const encryptedDocx = buildValidDocxBuffer({
        extraEntries: [
          { name: 'word/secret.xml', content: Buffer.from('<x/>'), flags: 0x0001 },
        ],
      });
      await assert.rejects(
        () => validateDocx(encryptedDocx),
        ResumeFileValidationException,
      );

      // Unix symlink entry (S_IFLNK = 0o120000 << 16)
      const symlinkEntryDocx = buildValidDocxBuffer({
        extraEntries: [
          {
            name: 'word/link.txt',
            content: Buffer.from('/etc/passwd'),
            externalFileAttributes: (0o120777 << 16) >>> 0,
          },
        ],
      });
      await assert.rejects(
        () => validateDocx(symlinkEntryDocx),
        ResumeFileValidationException,
      );

      // Invalid UTF-8 filename bytes
      const badUtf8Name = buildValidDocxBuffer({
        extraEntries: [
          {
            name: Buffer.from([0x77, 0x6f, 0x72, 0x64, 0x2f, 0xff, 0xfe]),
            content: Buffer.from('<x/>'),
          },
        ],
      });
      await assert.rejects(
        () => validateDocx(badUtf8Name),
        ResumeFileValidationException,
      );
    });

    it('should enforce local-header and signed/unsigned data-descriptor CRC32 and size consistency against central directory (R-09)', async () => {
      // Valid unsigned 12-byte data descriptor accepted
      const unsignedDdDocx = buildValidDocxBuffer({
        extraEntries: [
          {
            name: 'word/settings.xml',
            content: Buffer.from('<settings/>'),
            dataDescriptorMode: 'unsigned',
          },
        ],
      });
      assert.strictEqual((await validateDocx(unsignedDdDocx)).extension, 'docx');

      // Valid signed 16-byte data descriptor accepted
      const signedDdDocx = buildValidDocxBuffer({
        extraEntries: [
          {
            name: 'word/settings.xml',
            content: Buffer.from('<settings/>'),
            dataDescriptorMode: 'signed',
          },
        ],
      });
      assert.strictEqual((await validateDocx(signedDdDocx)).extension, 'docx');

      // Incorrect local-header CRC32 (non-DD mode)
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              extraEntries: [
                {
                  name: 'word/settings.xml',
                  content: Buffer.from('<settings/>'),
                  localCrc32: 0x12345678,
                },
              ],
            }),
          ),
        ResumeFileValidationException,
      );

      // Incorrect local-header compressed size (non-DD mode)
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              extraEntries: [
                {
                  name: 'word/settings.xml',
                  content: Buffer.from('<settings/>'),
                  localCompressedSize: 9999,
                },
              ],
            }),
          ),
        ResumeFileValidationException,
      );

      // Incorrect local-header uncompressed size (non-DD mode)
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              extraEntries: [
                {
                  name: 'word/settings.xml',
                  content: Buffer.from('<settings/>'),
                  localUncompressedSize: 9999,
                },
              ],
            }),
          ),
        ResumeFileValidationException,
      );

      // Incorrect signed data-descriptor CRC32
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              extraEntries: [
                {
                  name: 'word/settings.xml',
                  content: Buffer.from('<settings/>'),
                  dataDescriptorMode: 'signed',
                  ddCrc32: 0xdeadbeef,
                },
              ],
            }),
          ),
        ResumeFileValidationException,
      );

      // Incorrect signed data-descriptor compressed size
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              extraEntries: [
                {
                  name: 'word/settings.xml',
                  content: Buffer.from('<settings/>'),
                  dataDescriptorMode: 'signed',
                  ddCompressedSize: 7777,
                },
              ],
            }),
          ),
        ResumeFileValidationException,
      );

      // Incorrect unsigned data-descriptor uncompressed size
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              extraEntries: [
                {
                  name: 'word/settings.xml',
                  content: Buffer.from('<settings/>'),
                  dataDescriptorMode: 'unsigned',
                  ddUncompressedSize: 8888,
                },
              ],
            }),
          ),
        ResumeFileValidationException,
      );

      // Truncated data descriptor rejected
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              extraEntries: [
                {
                  name: 'word/settings.xml',
                  content: Buffer.from('<settings/>'),
                  dataDescriptorMode: 'truncated',
                },
              ],
            }),
          ),
        ResumeFileValidationException,
      );
    });

    it('should reject unsafe ZIP entry paths, duplicates, macros, entry-count limits, and actual streamed expansion-ratio bombs (R-01)', async () => {
      for (const badPath of [
        '../evil.xml',
        '/etc/passwd',
        'C:/Windows/win.ini',
        'C:relative.xml',
        'word\\evil.xml',
        'word/bad\x00name.xml',
      ]) {
        const badPathDocx = buildValidDocxBuffer({
          extraEntries: [{ name: badPath, content: Buffer.from('<x/>') }],
        });
        await assert.rejects(
          () => validateDocx(badPathDocx),
          ResumeFileValidationException,
        );
      }

      // Duplicate entry
      const dupDocx = buildValidDocxBuffer({
        extraEntries: [
          { name: 'word/document.xml', content: Buffer.from('<dup/>') },
        ],
      });
      await assert.rejects(() => validateDocx(dupDocx), ResumeFileValidationException);

      // Macro-enabled VBA project
      const macroDocx = buildValidDocxBuffer({
        extraEntries: [
          { name: 'word/vbaProject.bin', content: Buffer.from('VBA') },
        ],
      });
      await assert.rejects(
        () => validateDocx(macroDocx),
        ResumeFileValidationException,
      );

      // Exceeding entry count limit (> MAX_DOCX_ENTRY_COUNT)
      const manyEntries: ZipEntrySpec[] = [];
      for (let i = 0; i < MAX_DOCX_ENTRY_COUNT; i += 1) {
        manyEntries.push({
          name: `extra/file-${i}.txt`,
          content: Buffer.from('a'),
          compress: false,
        });
      }
      await assert.rejects(
        () => validateDocx(buildValidDocxBuffer({ extraEntries: manyEntries })),
        (err: unknown) =>
          err instanceof ResumeFileValidationException &&
          err.code === 'DOCX_SECURITY_LIMIT_EXCEEDED',
      );

      // ZIP bomb / excessive actual streamed compression expansion ratio (> 100x)
      const compressibleBomb = Buffer.alloc(512 * 1024, 0x41);
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              extraEntries: [
                {
                  name: 'word/media/bomb.bin',
                  content: compressibleBomb,
                  compress: true,
                },
              ],
            }),
          ),
        (err: unknown) =>
          err instanceof ResumeFileValidationException &&
          err.code === 'DOCX_SECURITY_LIMIT_EXCEEDED',
      );
    });

    it('should reject malformed XML with marker strings, comments/CDATA spoofing, wrong/undeclared namespaces, conflicting rels/content-types, XXE, and deep nesting (R-01)', async () => {
      // Malformed XML containing all expected marker strings
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              documentXml:
                '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><unclosed></w:document>',
            }),
          ),
        ResumeFileValidationException,
      );

      // Marker strings hidden inside XML comments/CDATA only (no real <w:body>)
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              documentXml:
                '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><!-- <w:body/> --><![CDATA[<w:body/>]]></w:document>',
            }),
          ),
        ResumeFileValidationException,
      );

      // Wrong namespace URI
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              documentXml:
                '<?xml version="1.0"?><w:document xmlns:w="http://evil.example/fake"><w:body/></w:document>',
            }),
          ),
        ResumeFileValidationException,
      );

      // Undeclared namespace prefix
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              documentXml:
                '<?xml version="1.0"?><w:document><w:body/></w:document>',
            }),
          ),
        ResumeFileValidationException,
      );

      // Namespace rebinding on <w:body> to wrong URI
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              documentXml:
                '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body xmlns:w="http://evil.example/rebound"/></w:document>',
            }),
          ),
        ResumeFileValidationException,
      );

      // [Content_Types].xml associates main document content type with WRONG part name
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              contentTypes:
                '<?xml version="1.0" encoding="UTF-8"?>' +
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
                '<Override PartName="/word/other.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
                '</Types>',
            }),
          ),
        ResumeFileValidationException,
      );

      // Conflicting multiple officeDocument relationships in _rels/.rels
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              rels:
                '<?xml version="1.0" encoding="UTF-8"?>' +
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
                '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
                '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
                '</Relationships>',
            }),
          ),
        ResumeFileValidationException,
      );

      // External relationship target
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              rels:
                '<?xml version="1.0"?>' +
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
                '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml" TargetMode="External"/>' +
                '</Relationships>',
            }),
          ),
        (err: unknown) =>
          err instanceof ResumeFileValidationException &&
          err.code === 'UNSAFE_XML_STRUCTURE',
      );

      // XXE DOCTYPE / ENTITY declaration
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              documentXml:
                '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>',
            }),
          ),
        (err: unknown) =>
          err instanceof ResumeFileValidationException &&
          err.code === 'UNSAFE_XML_STRUCTURE',
      );

      // Conflicting XML encoding declaration (declares UTF-16 on UTF-8 bytes)
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              documentXml:
                '<?xml version="1.0" encoding="UTF-16"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>',
            }),
          ),
        ResumeFileValidationException,
      );

      // Excessive XML nesting depth (> 64)
      const openNested = '<w:p>'.repeat(70);
      const closeNested = '</w:p>'.repeat(70);
      await assert.rejects(
        () =>
          validateDocx(
            buildValidDocxBuffer({
              documentXml:
                '<?xml version="1.0" encoding="UTF-8"?>' +
                `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${openNested}${closeNested}</w:body></w:document>`,
            }),
          ),
        (err: unknown) =>
          err instanceof ResumeFileValidationException &&
          err.code === 'DOCX_SECURITY_LIMIT_EXCEEDED',
      );
    });

    it('should sanitize original filenames safely without allowing path components or control characters', () => {
      assert.strictEqual(
        sanitizeOriginalFilename('C:\\Users\\Alice\\..\\CV_Final.pdf'),
        'CV_Final.pdf',
      );
      assert.strictEqual(
        sanitizeOriginalFilename('../../etc/resume.docx'),
        'resume.docx',
      );
      assert.throws(
        () => sanitizeOriginalFilename('bad\x00name.pdf'),
        ResumeFileValidationException,
      );
      assert.throws(
        () => sanitizeOriginalFilename('a'.repeat(256)),
        ResumeFileValidationException,
      );
    });
  });

  describe('C. Local Private Filesystem Security, Exclusive Write & Cleanup', () => {
    it('should write to quarantine with UUID key, prevent exclusive-create overwrite, preserve unrelated files, and support safe idempotent cleanup', async () => {
      const root = path.join(tempTestRoot, 'fs-ops');
      const fixedUuid = randomUUID();
      const adapter = LocalPrivateFileStorageAdapter.withCustomRoot(
        root,
        () => fixedUuid,
      );

      const bytes = Buffer.from('%PDF-1.7\nUnique content\n%%EOF\n');
      const stored = await adapter.saveToQuarantine({
        content: bytes,
        extension: 'pdf',
      });

      assert.strictEqual(
        stored.storageKey,
        `quarantine/resumes/${fixedUuid}.pdf`,
      );
      assert.strictEqual(stored.sizeBytes, bytes.length);
      assert.strictEqual(stored.sha256, computeSha256Hex(bytes));

      // Exclusive create collision MUST fail without overwriting or deleting existing file
      await assert.rejects(
        () =>
          adapter.saveToQuarantine({
            content: Buffer.from('%PDF-1.7\nDifferent\n'),
            extension: 'pdf',
          }),
        StorageOperationException,
      );
      const stillIntact = await fs.readFile(
        path.join(root, 'quarantine', 'resumes', `${fixedUuid}.pdf`),
      );
      assert.deepStrictEqual(stillIntact, bytes);

      // Write an unrelated second file
      const otherUuid = randomUUID();
      const otherAdapter = LocalPrivateFileStorageAdapter.withCustomRoot(
        root,
        () => otherUuid,
      );
      const otherStored = await otherAdapter.saveToQuarantine({
        content: Buffer.from('%PDF-1.7\nUnrelated\n'),
        extension: 'pdf',
      });

      // Promote first file to clean & read it back
      const cleanKey = await adapter.moveToClean(stored.storageKey);
      assert.strictEqual(cleanKey, `clean/resumes/${fixedUuid}.pdf`);
      const readBack = await adapter.readCleanFile(cleanKey);
      assert.deepStrictEqual(Buffer.from(readBack), bytes);

      // Delete first file twice (idempotent) & verify unrelated file untouched
      await adapter.deleteFile(cleanKey);
      await adapter.deleteFile(cleanKey);
      const unrelatedStillExists = await fs.stat(
        path.join(root, 'quarantine', 'resumes', `${otherUuid}.pdf`),
      );
      assert.strictEqual(unrelatedStillExists.isFile(), true);
      assert.strictEqual(
        (await otherAdapter.safeCleanupOwnedFile(otherStored.storageKey)).cleaned,
        true,
      );
    });

    it('should reject traversal, absolute, Windows drive, UNC, and symlink/junction escape paths', async () => {
      const root = path.join(tempTestRoot, 'fs-containment');
      const adapter = LocalPrivateFileStorageAdapter.withCustomRoot(root);
      await adapter.initializeDirectories();

      const badKeys = [
        '../outside.pdf',
        'quarantine/resumes/../../outside.pdf',
        'quarantine\\resumes\\file.pdf',
        '/etc/passwd',
        'C:\\Windows\\System32\\drivers\\etc\\hosts',
        '\\\\server\\share\\file.pdf',
        'quarantine/resumes/not-a-uuid.pdf',
        'quarantine/resumes/00000000-0000-4000-8000-000000000001.exe',
      ];
      for (const badKey of badKeys) {
        await assert.rejects(
          () => adapter.deleteFile(badKey),
          StorageContainmentException,
        );
      }

      // Safe cleanup on invalid key returns { cleaned: false } without throwing/masking caller errors
      const failedCleanup = await adapter.safeCleanupOwnedFile('../escape.pdf');
      assert.strictEqual(failedCleanup.cleaned, false);

      // Real symlink/junction escape test: replace quarantine/resumes with a junction/symlink to outsideDir
      const escapeRoot = path.join(tempTestRoot, 'fs-escape-root');
      const outsideDir = path.join(tempTestRoot, 'outside-target');
      await fs.mkdir(path.join(escapeRoot, 'quarantine'), { recursive: true });
      await fs.mkdir(path.join(escapeRoot, 'clean', 'resumes'), {
        recursive: true,
      });
      await fs.mkdir(outsideDir, { recursive: true });

      const linkPath = path.join(escapeRoot, 'quarantine', 'resumes');
      await fs.symlink(
        outsideDir,
        linkPath,
        process.platform === 'win32' ? 'junction' : 'dir',
      );

      const escapeAdapter =
        LocalPrivateFileStorageAdapter.withCustomRoot(escapeRoot);
      await assert.rejects(
        () => escapeAdapter.initializeDirectories(),
        StorageContainmentException,
      );
      await assert.rejects(
        () =>
          escapeAdapter.deleteFile(
            `quarantine/resumes/${randomUUID()}.pdf`,
          ),
        StorageContainmentException,
      );
    });

    it('should handle moveToClean collisions, destination failures, source unlink failures, compensation, failed compensation, ambiguous outcomes, and sentinel preservation (R-07)', async () => {
      const root = path.join(tempTestRoot, 'r07-promotion');
      const baseAdapter = LocalPrivateFileStorageAdapter.withCustomRoot(root);
      await baseAdapter.initializeDirectories();

      // Sentinel files in quarantine and clean that MUST remain completely unchanged
      const sentinelQKey = `quarantine/resumes/${randomUUID()}.pdf`;
      const sentinelCKey = `clean/resumes/${randomUUID()}.pdf`;
      const sentinelQPath = path.join(root, ...sentinelQKey.split('/'));
      const sentinelCPath = path.join(root, ...sentinelCKey.split('/'));
      await fs.writeFile(sentinelQPath, 'SENTINEL_Q', 'utf8');
      await fs.writeFile(sentinelCPath, 'SENTINEL_C', 'utf8');

      // 1. Missing source rejected
      await assert.rejects(
        () => baseAdapter.moveToClean(`quarantine/resumes/${randomUUID()}.pdf`),
        StorageOperationException,
      );

      // 2. Destination collision leaves existing clean file untouched
      const collideId = randomUUID();
      const collideQKey = `quarantine/resumes/${collideId}.pdf`;
      const collideCKey = `clean/resumes/${collideId}.pdf`;
      await fs.writeFile(
        path.join(root, ...collideQKey.split('/')),
        'NEW_SOURCE_BYTES',
        'utf8',
      );
      await fs.writeFile(
        path.join(root, ...collideCKey.split('/')),
        'PRE_EXISTING_CLEAN_BYTES',
        'utf8',
      );
      await assert.rejects(
        () => baseAdapter.moveToClean(collideQKey),
        StorageOperationException,
      );
      assert.strictEqual(
        await fs.readFile(path.join(root, ...collideCKey.split('/')), 'utf8'),
        'PRE_EXISTING_CLEAN_BYTES',
      );
      assert.strictEqual(
        await fs.readFile(path.join(root, ...collideQKey.split('/')), 'utf8'),
        'NEW_SOURCE_BYTES',
      );

      // 3. Unsafe destination (directory placed at clean target) rejected
      const unsafeDestId = randomUUID();
      const unsafeDestQKey = `quarantine/resumes/${unsafeDestId}.pdf`;
      const unsafeDestCPath = path.join(
        root,
        'clean',
        'resumes',
        `${unsafeDestId}.pdf`,
      );
      await fs.writeFile(
        path.join(root, ...unsafeDestQKey.split('/')),
        'SOURCE_BYTES',
        'utf8',
      );
      await fs.mkdir(unsafeDestCPath);
      await assert.rejects(
        () => baseAdapter.moveToClean(unsafeDestQKey),
        StorageContainmentException,
      );

      // 4. Destination creation failure (fault-injected link EIO) leaves source intact
      const linkFailId = randomUUID();
      const linkFailQKey = `quarantine/resumes/${linkFailId}.pdf`;
      await fs.writeFile(
        path.join(root, ...linkFailQKey.split('/')),
        'LINK_FAIL_BYTES',
        'utf8',
      );
      const linkFailAdapter = LocalPrivateFileStorageAdapter.withCustomRoot(
        root,
        randomUUID,
        {
          link: (async () => {
            const err = new Error('EIO') as NodeJS.ErrnoException;
            err.code = 'EIO';
            throw err;
          }) as typeof fs.link,
        },
      );
      await assert.rejects(
        () => linkFailAdapter.moveToClean(linkFailQKey),
        StorageOperationException,
      );
      assert.strictEqual(
        await fs.readFile(path.join(root, ...linkFailQKey.split('/')), 'utf8'),
        'LINK_FAIL_BYTES',
      );

      // 5. Source removal failure triggers successful compensation (newly created dest unlinked, source intact)
      const compOkId = randomUUID();
      const compOkQKey = `quarantine/resumes/${compOkId}.pdf`;
      const compOkQPath = path.join(root, ...compOkQKey.split('/'));
      const compOkCPath = path.join(root, 'clean', 'resumes', `${compOkId}.pdf`);
      await fs.writeFile(compOkQPath, 'COMP_OK_BYTES', 'utf8');
      const compOkAdapter = LocalPrivateFileStorageAdapter.withCustomRoot(
        root,
        randomUUID,
        {
          unlink: (async (target: Parameters<typeof fs.unlink>[0]) => {
            if (path.resolve(String(target)) === path.resolve(compOkQPath)) {
              const err = new Error('EBUSY') as NodeJS.ErrnoException;
              err.code = 'EBUSY';
              throw err;
            }
            return fs.unlink(target);
          }) as typeof fs.unlink,
        },
      );
      await assert.rejects(
        () => compOkAdapter.moveToClean(compOkQKey),
        StorageOperationException,
      );
      // Newly created clean destination must have been compensated (removed), source intact
      await assert.rejects(() => fs.stat(compOkCPath));
      assert.strictEqual(await fs.readFile(compOkQPath, 'utf8'), 'COMP_OK_BYTES');

      // 6. Failed compensation preserves original StorageOperationException
      const compFailId = randomUUID();
      const compFailQKey = `quarantine/resumes/${compFailId}.pdf`;
      const compFailQPath = path.join(root, ...compFailQKey.split('/'));
      const compFailCPath = path.join(
        root,
        'clean',
        'resumes',
        `${compFailId}.pdf`,
      );
      await fs.writeFile(compFailQPath, 'COMP_FAIL_BYTES', 'utf8');
      const compFailAdapter = LocalPrivateFileStorageAdapter.withCustomRoot(
        root,
        randomUUID,
        {
          unlink: (async () => {
            const err = new Error('EPERM') as NodeJS.ErrnoException;
            err.code = 'EPERM';
            throw err;
          }) as typeof fs.unlink,
        },
      );
      await assert.rejects(
        () => compFailAdapter.moveToClean(compFailQKey),
        (err: unknown) =>
          err instanceof StorageOperationException &&
          err.message.includes('Failed to remove quarantine source file'),
      );
      // Both remain for manual reconciliation
      assert.strictEqual(await fs.readFile(compFailQPath, 'utf8'), 'COMP_FAIL_BYTES');
      assert.strictEqual(await fs.readFile(compFailCPath, 'utf8'), 'COMP_FAIL_BYTES');

      // 7. Ambiguous outcome: source disappears before compensation check -> MUST NOT delete the only remaining valid file!
      const ambigId = randomUUID();
      const ambigQKey = `quarantine/resumes/${ambigId}.pdf`;
      const ambigQPath = path.join(root, ...ambigQKey.split('/'));
      const ambigCPath = path.join(root, 'clean', 'resumes', `${ambigId}.pdf`);
      await fs.writeFile(ambigQPath, 'AMBIGUOUS_BYTES', 'utf8');
      const ambigAdapter = LocalPrivateFileStorageAdapter.withCustomRoot(
        root,
        randomUUID,
        {
          unlink: (async (target: Parameters<typeof fs.unlink>[0]) => {
            if (path.resolve(String(target)) === path.resolve(ambigQPath)) {
              // Simulate source actually unlinked externally/concurrently, then error returned
              await fs.unlink(target);
              const err = new Error('EIO_AFTER_UNLINK') as NodeJS.ErrnoException;
              err.code = 'EIO';
              throw err;
            }
            return fs.unlink(target);
          }) as typeof fs.unlink,
        },
      );
      await assert.rejects(
        () => ambigAdapter.moveToClean(ambigQKey),
        StorageOperationException,
      );
      // Clean destination MUST be preserved because source is gone (only remaining valid copy)
      assert.strictEqual(await fs.readFile(ambigCPath, 'utf8'), 'AMBIGUOUS_BYTES');

      // 8. Repeated promotion attempt after successful promotion fails cleanly
      const repeatId = randomUUID();
      const repeatQKey = `quarantine/resumes/${repeatId}.pdf`;
      await fs.writeFile(
        path.join(root, ...repeatQKey.split('/')),
        'REPEAT_BYTES',
        'utf8',
      );
      const promotedKey = await baseAdapter.moveToClean(repeatQKey);
      assert.strictEqual(promotedKey, `clean/resumes/${repeatId}.pdf`);
      await assert.rejects(
        () => baseAdapter.moveToClean(repeatQKey),
        StorageOperationException,
      );

      // Sentinel files remain completely unchanged
      assert.strictEqual(await fs.readFile(sentinelQPath, 'utf8'), 'SENTINEL_Q');
      assert.strictEqual(await fs.readFile(sentinelCPath, 'utf8'), 'SENTINEL_C');
    });

    it('should refuse compensation when source or destination is replaced with a different file identity or identity is unavailable (R-07)', async () => {
      const root = path.join(tempTestRoot, 'r07-identity');
      const baseAdapter = LocalPrivateFileStorageAdapter.withCustomRoot(root);
      await baseAdapter.initializeDirectories();

      // 1. Source replaced with a DIFFERENT file (different inode) before compensation -> MUST preserve destination!
      const srcRepId = randomUUID();
      const srcRepQKey = `quarantine/resumes/${srcRepId}.pdf`;
      const srcRepQPath = path.join(root, ...srcRepQKey.split('/'));
      const srcRepCPath = path.join(root, 'clean', 'resumes', `${srcRepId}.pdf`);
      await fs.writeFile(srcRepQPath, 'ORIGINAL_SOURCE', 'utf8');

      const srcRepAdapter = LocalPrivateFileStorageAdapter.withCustomRoot(
        root,
        randomUUID,
        {
          unlink: (async (target: Parameters<typeof fs.unlink>[0]) => {
            if (path.resolve(String(target)) === path.resolve(srcRepQPath)) {
              // Simulate source replaced by a completely different file (new inode)
              await fs.unlink(srcRepQPath);
              await fs.writeFile(srcRepQPath, 'DIFFERENT_REPLACEMENT', 'utf8');
              const err = new Error('EBUSY') as NodeJS.ErrnoException;
              err.code = 'EBUSY';
              throw err;
            }
            return fs.unlink(target);
          }) as typeof fs.unlink,
        },
      );
      await assert.rejects(
        () => srcRepAdapter.moveToClean(srcRepQKey),
        StorageOperationException,
      );
      // Destination STILL holds ORIGINAL_SOURCE and was NOT deleted!
      assert.strictEqual(await fs.readFile(srcRepCPath, 'utf8'), 'ORIGINAL_SOURCE');

      // 2. Destination replaced with a DIFFERENT file (different inode) before compensation -> MUST preserve replacement destination!
      const dstRepId = randomUUID();
      const dstRepQKey = `quarantine/resumes/${dstRepId}.pdf`;
      const dstRepQPath = path.join(root, ...dstRepQKey.split('/'));
      const dstRepCPath = path.join(root, 'clean', 'resumes', `${dstRepId}.pdf`);
      await fs.writeFile(dstRepQPath, 'ORIGINAL_SOURCE_2', 'utf8');

      const dstRepAdapter = LocalPrivateFileStorageAdapter.withCustomRoot(
        root,
        randomUUID,
        {
          unlink: (async (target: Parameters<typeof fs.unlink>[0]) => {
            if (path.resolve(String(target)) === path.resolve(dstRepQPath)) {
              await fs.unlink(dstRepCPath);
              await fs.writeFile(dstRepCPath, 'OTHER_OP_CLEAN_FILE', 'utf8');
              const err = new Error('EBUSY') as NodeJS.ErrnoException;
              err.code = 'EBUSY';
              throw err;
            }
            return fs.unlink(target);
          }) as typeof fs.unlink,
        },
      );
      await assert.rejects(
        () => dstRepAdapter.moveToClean(dstRepQKey),
        StorageOperationException,
      );
      assert.strictEqual(
        await fs.readFile(dstRepCPath, 'utf8'),
        'OTHER_OP_CLEAN_FILE',
      );

      // 3. Unavailable file identity (ino === 0n) -> MUST fail safe and preserve destination!
      const noInoId = randomUUID();
      const noInoQKey = `quarantine/resumes/${noInoId}.pdf`;
      const noInoQPath = path.join(root, ...noInoQKey.split('/'));
      const noInoCPath = path.join(root, 'clean', 'resumes', `${noInoId}.pdf`);
      await fs.writeFile(noInoQPath, 'NO_INO_BYTES', 'utf8');

      const noInoAdapter = LocalPrivateFileStorageAdapter.withCustomRoot(
        root,
        randomUUID,
        {
          lstat: (async (
            p: Parameters<typeof fs.lstat>[0],
            opts?: Parameters<typeof fs.lstat>[1],
          ) => {
            const real = await fs.lstat(p, opts);
            if (path.resolve(String(p)) === path.resolve(noInoQPath)) {
              return {
                dev: 0n,
                ino: 0n,
                isSymbolicLink: () => false,
                isFile: () => true,
                isDirectory: () => false,
              };
            }
            return real;
          }) as typeof fs.lstat,
          unlink: (async () => {
            const err = new Error('EBUSY') as NodeJS.ErrnoException;
            err.code = 'EBUSY';
            throw err;
          }) as typeof fs.unlink,
        },
      );
      await assert.rejects(
        () => noInoAdapter.moveToClean(noInoQKey),
        StorageOperationException,
      );
      assert.strictEqual(await fs.readFile(noInoCPath, 'utf8'), 'NO_INO_BYTES');

      // 4. saveToQuarantine partial-write cleanup preserves a replacement file with a different identity
      const partialId = randomUUID();
      const partialPath = path.join(
        root,
        'quarantine',
        'resumes',
        `${partialId}.pdf`,
      );
      const partialAdapter = LocalPrivateFileStorageAdapter.withCustomRoot(
        root,
        () => partialId,
        {
          open: (async (
            p: Parameters<typeof fs.open>[0],
            flags?: Parameters<typeof fs.open>[1],
            mode?: Parameters<typeof fs.open>[2],
          ) => {
            const realHandle = await fs.open(p, flags, mode);
            const realStat = await realHandle.stat({ bigint: true });
            return {
              stat: async () => realStat,
              write: async () => {
                await realHandle.close();
                await fs.unlink(partialPath);
                await fs.writeFile(partialPath, 'REPLACED_BY_OTHER_OP', 'utf8');
                throw new Error('EIO');
              },
              sync: async () => {},
              close: async () => {},
            } as unknown as fs.FileHandle;
          }) as typeof fs.open,
        },
      );
      await assert.rejects(
        () =>
          partialAdapter.saveToQuarantine({
            content: Buffer.from('%PDF-1.7\nFail\n'),
            extension: 'pdf',
          }),
        StorageOperationException,
      );
      assert.strictEqual(
        await fs.readFile(partialPath, 'utf8'),
        'REPLACED_BY_OTHER_OP',
      );
    });

    it('should reject readCleanFile and deleteFile if a higher storage-root ancestor is replaced with a junction after setup', async () => {
      const parentContainer = path.join(tempTestRoot, 'r07-ancestor-swap');
      const liveRoot = path.join(parentContainer, 'tenant-dir', 'private-root');
      const externalCopy = path.join(tempTestRoot, 'r07-external-copy');
      await fs.mkdir(parentContainer, { recursive: true });
      await fs.mkdir(externalCopy, { recursive: true });

      const adapter = LocalPrivateFileStorageAdapter.withCustomRoot(liveRoot);
      const stored = await adapter.saveToQuarantine({
        content: Buffer.from('%PDF-1.7\nAncestor Swap Test\n%%EOF\n'),
        extension: 'pdf',
      });
      const cleanKey = await adapter.moveToClean(stored.storageKey);

      // Swap the higher ancestor `tenant-dir` with a junction to an external directory
      const movedOriginal = path.join(tempTestRoot, 'r07-moved-original');
      await fs.rename(path.join(parentContainer, 'tenant-dir'), movedOriginal);
      await fs.symlink(
        movedOriginal,
        path.join(parentContainer, 'tenant-dir'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );

      await assert.rejects(
        () => adapter.readCleanFile(cleanKey),
        StorageContainmentException,
      );
      await assert.rejects(
        () => adapter.deleteFile(cleanKey),
        StorageContainmentException,
      );
    });
  });

  describe('D. Checksum & RFC 8785 Canonical Request Fingerprint', () => {
    const fingerprintService = new Rfc8785RequestFingerprintService();

    it('should match known SHA-256 vectors, IEEE CRC32 vector, and official RFC 8785 JCS canonicalization vectors', () => {
      assert.strictEqual(
        computeSha256Hex(new Uint8Array(0)),
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      );
      assert.strictEqual(
        computeSha256Hex(Buffer.from('abc', 'utf8')),
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      );

      // Native Node.js 24 CRC32 known IEEE 802.3 test vector ("123456789" -> 0xcbf43926) (R-05)
      assert.strictEqual(typeof crc32, 'function');
      assert.strictEqual(crc32(Buffer.from('123456789', 'ascii')), 0xcbf43926);

      // RFC 8785 Section 3.2.3 key sorting & number serialization (-0 -> 0)
      assert.strictEqual(
        canonicalizeRfc8785({ b: -0, a: 1, '\u20ac': 'Euro', '\r': 'CR' }),
        '{"\\r":"CR","a":1,"b":0,"€":"Euro"}',
      );
      assert.strictEqual(
        canonicalizeRfc8785({ nested: { z: [true, false, null], a: 'ok' } }),
        '{"nested":{"a":"ok","z":[true,false,null]}}',
      );

      // Invalid canonical inputs fail safely
      assert.throws(() => canonicalizeRfc8785({ x: Number.NaN }));
      assert.throws(() => canonicalizeRfc8785({ x: Number.POSITIVE_INFINITY }));
      assert.throws(() => canonicalizeRfc8785({ x: undefined }));
      assert.throws(() => canonicalizeRfc8785({ x: BigInt(1) }));
      assert.throws(() => canonicalizeRfc8785({ x: '\uD800' })); // lone high surrogate
      assert.throws(() => canonicalizeRfc8785({ x: new Date() })); // non-plain object
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      assert.throws(() => canonicalizeRfc8785(circular));
    });

    it('should enforce strict boolean privacyConsent and resumeContent/resumeSha256 consistency (R-04)', () => {
      const resumeBytes = Buffer.from('%PDF-1.7\nStrict Check\n%%EOF\n');
      const resumeSha256 = computeSha256Hex(resumeBytes);
      const base = {
        vacancyId: '00000000-0000-4000-8000-000000000001',
        candidateName: 'Jane Doe',
        candidateEmail: 'jane@example.com',
        candidatePhone: '+628123456789',
        coverLetter: 'Hello',
        privacyPolicyVersion: 'v1.0',
      };

      // Valid boolean true vs false produce distinct hashes
      const fpTrue = fingerprintService.computePublicApplicationFingerprint({
        ...base,
        privacyConsent: true,
        resumeSha256,
      });
      const fpFalse = fingerprintService.computePublicApplicationFingerprint({
        ...base,
        privacyConsent: false,
        resumeSha256,
      });
      assert.notStrictEqual(fpTrue, fpFalse);

      // Invalid runtime consent values MUST be rejected (no Boolean() coercion)
      for (const badConsent of [
        'true',
        'false',
        1,
        0,
        null,
        undefined,
        {},
        [],
      ]) {
        assert.throws(() =>
          fingerprintService.computePublicApplicationFingerprint({
            ...base,
            privacyConsent: badConsent as unknown as boolean,
            resumeSha256,
          }),
        );
      }

      // Matching resumeContent + resumeSha256 succeeds and equals bytes-only hash
      const fpBoth = fingerprintService.computePublicApplicationFingerprint({
        ...base,
        privacyConsent: true,
        resumeContent: resumeBytes,
        resumeSha256,
      });
      assert.strictEqual(fpBoth, fpTrue);

      // Conflicting resumeContent + resumeSha256 MUST be rejected
      assert.throws(() =>
        fingerprintService.computePublicApplicationFingerprint({
          ...base,
          privacyConsent: true,
          resumeContent: resumeBytes,
          resumeSha256: 'a'.repeat(64),
        }),
      );

      // Invalid digest format (uppercase, wrong length) and empty bytes rejected
      assert.throws(() =>
        fingerprintService.computePublicApplicationFingerprint({
          ...base,
          privacyConsent: true,
          resumeSha256: resumeSha256.toUpperCase(),
        }),
      );
      assert.throws(() =>
        fingerprintService.computePublicApplicationFingerprint({
          ...base,
          privacyConsent: true,
          resumeContent: new Uint8Array(0),
        }),
      );
    });

    it('should produce stable fingerprints for semantically identical submissions and change on any semantic field or file byte change', async () => {
      const resumeBytes = Buffer.from('%PDF-1.7\nResume V1\n%%EOF\n');
      const resumeSha256 = computeSha256Hex(resumeBytes);

      const fp1 = fingerprintService.computePublicApplicationFingerprint({
        vacancyId: '00000000-0000-4000-8000-000000000001',
        candidateName: '  Jane Doe  ',
        candidateEmail: '  Jane.Doe+Job@Example.COM  ',
        candidatePhone: '  +628123456789  ',
        coverLetter: '  Excited to apply  ',
        privacyConsent: true,
        privacyPolicyVersion: ' v1.0 ',
        resumeSha256,
      });

      const fp2 = fingerprintService.computePublicApplicationFingerprint({
        vacancyId: '00000000-0000-4000-8000-000000000001',
        candidateName: 'Jane Doe',
        candidateEmail: 'jane.doe+job@example.com',
        candidatePhone: '+628123456789',
        coverLetter: 'Excited to apply',
        privacyConsent: true,
        privacyPolicyVersion: 'v1.0',
        resumeContent: resumeBytes,
      });

      assert.strictEqual(fp1, fp2);
      assert.match(fp1, /^[0-9a-f]{64}$/);

      // Changing only originalFilename in port call does NOT change fingerprint
      const portFp1 = await fingerprintService.computeFingerprint(
        { z: 1, a: 'ok' },
        [
          {
            fieldName: 'resume',
            originalFilename: 'cv_v1.pdf',
            mimeType: 'application/pdf',
            sizeBytes: resumeBytes.length,
            content: resumeBytes,
          },
        ],
      );
      const portFp2 = await fingerprintService.computeFingerprint(
        { a: 'ok', z: 1 },
        [
          {
            fieldName: 'resume',
            originalFilename: 'renamed_completely_different.pdf',
            mimeType: 'application/pdf',
            sizeBytes: resumeBytes.length,
            content: resumeBytes,
          },
        ],
      );
      assert.strictEqual(portFp1, portFp2);

      // Changing any semantic field or file bytes changes fingerprint
      const changedVacancy = fingerprintService.computePublicApplicationFingerprint({
        vacancyId: '00000000-0000-4000-8000-000000000002',
        candidateName: 'Jane Doe',
        candidateEmail: 'jane.doe+job@example.com',
        candidatePhone: '+628123456789',
        coverLetter: 'Excited to apply',
        privacyConsent: true,
        privacyPolicyVersion: 'v1.0',
        resumeSha256,
      });
      const changedFile = fingerprintService.computePublicApplicationFingerprint({
        vacancyId: '00000000-0000-4000-8000-000000000001',
        candidateName: 'Jane Doe',
        candidateEmail: 'jane.doe+job@example.com',
        candidatePhone: '+628123456789',
        coverLetter: 'Excited to apply',
        privacyConsent: true,
        privacyPolicyVersion: 'v1.0',
        resumeContent: Buffer.from('%PDF-1.7\nResume V2\n%%EOF\n'),
      });
      assert.notStrictEqual(fp1, changedVacancy);
      assert.notStrictEqual(fp1, changedFile);
    });
  });

  describe('E. Cryptographic Application Number Generator (MSO-YYMMDD-XXXXX, WIB)', () => {
    it('should generate valid 16-char MSO-YYMMDD-XXXXX numbers with CSPRNG and exact WIB boundaries', () => {
      const gen = new CryptoApplicationNumberGenerator();
      const num1 = gen.generate(new Date('2026-12-03T16:59:59Z'));
      const num2 = gen.generate(new Date('2026-12-03T17:00:00Z'));
      const num3 = gen.generate(new Date('2026-12-31T17:00:00Z'));
      const numLeap = gen.generate(new Date('2028-02-28T17:00:00Z'));

      assert.match(num1.getValue(), /^MSO-261203-[A-Z0-9]{5}$/);
      assert.match(num2.getValue(), /^MSO-261204-[A-Z0-9]{5}$/);
      assert.match(num3.getValue(), /^MSO-270101-[A-Z0-9]{5}$/);
      assert.match(numLeap.getValue(), /^MSO-280229-[A-Z0-9]{5}$/);
      assert.strictEqual(num1.getValue().length, 16);

      // Deterministic controlled-randomness test for collision simulation
      const fixedGen = CryptoApplicationNumberGenerator.withRandomProvider(
        () => 0,
      );
      assert.strictEqual(
        fixedGen.generate(new Date('2026-12-03T10:00:00Z')).getValue(),
        'MSO-261203-AAAAA',
      );

      // R-06: Legacy fixed-suffix ApplicationNumber.generate() helper must not exist
      assert.strictEqual('generate' in ApplicationNumber, false);

      // Production generator does not return a fixed suffix across samples
      const samples = new Set<string>();
      for (let i = 0; i < 10; i += 1) {
        samples.add(gen.generate(new Date('2026-12-03T10:00:00Z')).getValue());
      }
      assert.ok(samples.size > 1);

      // Invalid date rejected
      assert.throws(() => gen.generate(new Date('invalid')));

      // Historical APP-YYYYMMDD-XXXXX number remains safely rehydratable
      const legacy = ApplicationNumber.create('APP-20260115-X9Y8Z');
      assert.strictEqual(legacy.isLegacyFormat(), true);
      assert.strictEqual(legacy.isCanonicalMsoFormat(), false);
    });
  });
});
