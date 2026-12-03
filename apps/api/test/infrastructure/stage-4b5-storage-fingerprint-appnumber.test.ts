import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';
import { randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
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
  readonly name: string;
  readonly content: Buffer;
  readonly compress?: boolean;
  readonly flags?: number;
  readonly declaredUncompressedSize?: number;
}

/**
 * Builds a minimal, spec-compliant ZIP archive in memory for deterministic DOCX testing.
 */
function buildZipBuffer(entries: readonly ZipEntrySpec[]): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const useDeflate = entry.compress ?? true;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflateRawSync(entry.content) : entry.content;
    const checksum = crc32(entry.content);
    const uncompressedSize =
      entry.declaredUncompressedSize ?? entry.content.length;
    const flags = entry.flags ?? 0;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressedSize, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4);
    cdHeader.writeUInt16LE(20, 6);
    cdHeader.writeUInt16LE(flags, 8);
    cdHeader.writeUInt16LE(method, 10);
    cdHeader.writeUInt32LE(checksum, 16);
    cdHeader.writeUInt32LE(payload.length, 20);
    cdHeader.writeUInt32LE(uncompressedSize, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt16LE(0, 30);
    cdHeader.writeUInt16LE(0, 32);
    cdHeader.writeUInt16LE(0, 34);
    cdHeader.writeUInt16LE(0, 36);
    cdHeader.writeUInt32LE(0, 38);
    cdHeader.writeUInt32LE(offset, 42);

    cdParts.push(cdHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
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

    it('should reject invalid, empty, control-char, UNC, public web root, and filesystem root configurations', () => {
      const repoRoot = findMonorepoRoot();
      assert.throws(() => resolveFileStorageRoot({ FILE_STORAGE_ROOT: '   ' }));
      assert.throws(() =>
        resolveFileStorageRoot({ FILE_STORAGE_ROOT: 'bad\0path' }),
      );
      assert.throws(() =>
        resolveFileStorageRoot({ FILE_STORAGE_ROOT: '\\\\server\\share\\dir' }),
      );
      assert.throws(() =>
        resolveFileStorageRoot({
          FILE_STORAGE_ROOT: path.join(repoRoot, 'apps', 'web', 'public', 'cv'),
        }),
      );
      assert.throws(() =>
        resolveFileStorageRoot({
          FILE_STORAGE_ROOT: path.parse(tempTestRoot).root,
        }),
      );
    });

    it('should initialize quarantine/resumes and clean/resumes idempotently and safely under concurrency', async () => {
      const root = path.join(tempTestRoot, 'init-concurrent');
      const adapter = LocalPrivateFileStorageAdapter.withCustomRoot(root);

      await Promise.all([
        adapter.initializeDirectories(),
        adapter.initializeDirectories(),
        adapter.initializeDirectories(),
      ]);

      const qStat = await fs.stat(path.join(root, 'quarantine', 'resumes'));
      const cStat = await fs.stat(path.join(root, 'clean', 'resumes'));
      assert.strictEqual(qStat.isDirectory(), true);
      assert.strictEqual(cStat.isDirectory(), true);
    });
  });

  describe('B. Resume File Validation (PDF, DOCX, Size, Archive Limits, Filename)', () => {
    const validator = new ResumeFileValidator();

    it('should accept valid PDF, exact 5 MiB PDF, and valid DOCX with PENDING initial scan status', () => {
      const validPdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
      const resPdf = validator.validate({
        content: validPdf,
        originalFilename: '  Jane_Doe_CV.pdf  ',
        declaredMimeType: APPROVED_RESUME_MIME_TYPES.pdf,
      });
      assert.strictEqual(resPdf.extension, 'pdf');
      assert.strictEqual(resPdf.sanitizedFilename, 'Jane_Doe_CV.pdf');
      assert.strictEqual(resPdf.sizeBytes, validPdf.length);
      assert.strictEqual(resPdf.sha256, computeSha256Hex(validPdf));
      assert.strictEqual(resPdf.initialScanStatus, 'PENDING');

      // Exact 5 MiB boundary accepted
      const exactMaxPdf = Buffer.alloc(MAX_RESUME_SIZE_BYTES, 0x20);
      Buffer.from('%PDF-1.4\n').copy(exactMaxPdf, 0);
      const resMax = validator.validate({
        content: exactMaxPdf,
        originalFilename: 'max.pdf',
        declaredMimeType: APPROVED_RESUME_MIME_TYPES.pdf,
      });
      assert.strictEqual(resMax.sizeBytes, MAX_RESUME_SIZE_BYTES);

      // Valid DOCX accepted
      const validDocx = buildValidDocxBuffer();
      const resDocx = validator.validate({
        content: validDocx,
        originalFilename: 'resume.docx',
        declaredMimeType: APPROVED_RESUME_MIME_TYPES.docx,
      });
      assert.strictEqual(resDocx.extension, 'docx');
      assert.strictEqual(resDocx.initialScanStatus, 'PENDING');
    });

    it('should reject empty, oversized (5 MiB + 1), unsupported extension, MIME mismatch, and invalid PDF signature', () => {
      assert.throws(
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
      assert.throws(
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

      assert.throws(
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

      assert.throws(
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

      assert.throws(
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

    it('should reject generic ZIP, corrupted ZIP, missing OOXML, traversal, duplicate, macro, entry-limit, expansion-ratio, and unsafe XML DOCX files', () => {
      const validateDocx = (content: Buffer) =>
        validator.validate({
          content,
          originalFilename: 'bad.docx',
          declaredMimeType: APPROVED_RESUME_MIME_TYPES.docx,
        });

      // Generic ZIP disguised as DOCX
      const genericZip = buildZipBuffer([
        { name: 'hello.txt', content: Buffer.from('hello world') },
      ]);
      assert.throws(() => validateDocx(genericZip), ResumeFileValidationException);

      // Corrupted ZIP
      assert.throws(
        () => validateDocx(Buffer.from('PK\x03\x04corrupted-bytes')),
        ResumeFileValidationException,
      );

      // Unsafe traversal entry
      const traversalDocx = buildValidDocxBuffer({
        extraEntries: [
          { name: '../evil.xml', content: Buffer.from('<x/>') },
        ],
      });
      assert.throws(() => validateDocx(traversalDocx), ResumeFileValidationException);

      // Duplicate critical entry
      const dupDocx = buildValidDocxBuffer({
        extraEntries: [
          { name: 'word/document.xml', content: Buffer.from('<dup/>') },
        ],
      });
      assert.throws(() => validateDocx(dupDocx), ResumeFileValidationException);

      // Macro-enabled VBA project disguised as DOCX
      const macroDocx = buildValidDocxBuffer({
        extraEntries: [
          { name: 'word/vbaProject.bin', content: Buffer.from('VBA') },
        ],
      });
      assert.throws(() => validateDocx(macroDocx), ResumeFileValidationException);

      // Exceeding entry count limit (> MAX_DOCX_ENTRY_COUNT)
      const manyEntries: ZipEntrySpec[] = [];
      for (let i = 0; i < MAX_DOCX_ENTRY_COUNT; i += 1) {
        manyEntries.push({
          name: `extra/file-${i}.txt`,
          content: Buffer.from('a'),
          compress: false,
        });
      }
      const tooManyDocx = buildValidDocxBuffer({ extraEntries: manyEntries });
      assert.throws(
        () => validateDocx(tooManyDocx),
        (err: unknown) =>
          err instanceof ResumeFileValidationException &&
          err.code === 'DOCX_SECURITY_LIMIT_EXCEEDED',
      );

      // ZIP bomb / excessive compression expansion ratio (> 100x)
      const compressibleBomb = Buffer.alloc(512 * 1024, 0x41); // 512 KiB of 'A' compresses to < 600 bytes (> 800x ratio)
      const bombDocx = buildValidDocxBuffer({
        extraEntries: [
          { name: 'word/media/bomb.bin', content: compressibleBomb, compress: true },
        ],
      });
      assert.throws(
        () => validateDocx(bombDocx),
        (err: unknown) =>
          err instanceof ResumeFileValidationException &&
          err.code === 'DOCX_SECURITY_LIMIT_EXCEEDED',
      );

      // Unsafe XML with DOCTYPE / ENTITY (XXE)
      const xxeDocx = buildValidDocxBuffer({
        documentXml:
          '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>',
      });
      assert.throws(
        () => validateDocx(xxeDocx),
        (err: unknown) =>
          err instanceof ResumeFileValidationException &&
          err.code === 'UNSAFE_XML_STRUCTURE',
      );

      // External relationship target
      const externalRelDocx = buildValidDocxBuffer({
        rels:
          '<?xml version="1.0"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml" TargetMode="External"/>' +
          '</Relationships>',
      });
      assert.throws(
        () => validateDocx(externalRelDocx),
        (err: unknown) =>
          err instanceof ResumeFileValidationException &&
          err.code === 'UNSAFE_XML_STRUCTURE',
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
  });

  describe('D. Checksum & RFC 8785 Canonical Request Fingerprint', () => {
    const fingerprintService = new Rfc8785RequestFingerprintService();

    it('should match known SHA-256 vectors and official RFC 8785 JCS canonicalization vectors', () => {
      assert.strictEqual(
        computeSha256Hex(new Uint8Array(0)),
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      );
      assert.strictEqual(
        computeSha256Hex(Buffer.from('abc', 'utf8')),
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      );

      // RFC 8785 Section 3.2.3 key sorting & number serialization (-0 -> 0)
      assert.strictEqual(
        canonicalizeRfc8785({ b: -0, a: 1, '\u20ac': 'Euro', '\r': 'CR' }),
        '{"\\r":"CR","a":1,"b":0,"€":"Euro"}',
      );

      // Invalid canonical inputs fail safely
      assert.throws(() => canonicalizeRfc8785({ x: Number.NaN }));
      assert.throws(() => canonicalizeRfc8785({ x: undefined }));
      assert.throws(() => canonicalizeRfc8785({ x: BigInt(1) }));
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
    });
  });
});
