import { Injectable } from '@nestjs/common';
import { crc32, inflateRawSync } from 'node:zlib';
import { DocumentScanStatus } from '../../application/ports';
import { computeSha256Hex } from './file-checksum.util';

export const MAX_RESUME_SIZE_BYTES = 5 * 1024 * 1024; // 5,242,880 bytes
export const MAX_ORIGINAL_FILENAME_LENGTH = 255;

// Explicit DOCX archive safety thresholds
export const MAX_DOCX_ENTRY_COUNT = 200;
export const MAX_DOCX_ENTRY_UNCOMPRESSED_BYTES = 10 * 1024 * 1024; // 10 MiB per entry
export const MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES = 25 * 1024 * 1024; // 25 MiB total
export const MAX_DOCX_EXPANSION_RATIO = 100;
export const MAX_DOCX_EXPANSION_CHECK_MIN_BYTES = 1024;
export const MAX_DOCX_XML_INSPECTION_BYTES = 5 * 1024 * 1024; // 5 MiB

export type ApprovedResumeExtension = 'pdf' | 'docx';

export const APPROVED_RESUME_MIME_TYPES: Record<ApprovedResumeExtension, string> =
  {
    pdf: 'application/pdf',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  };

export interface ResumeFileValidationInput {
  readonly content: Uint8Array;
  readonly originalFilename: string;
  readonly declaredMimeType: string;
}

export interface ValidatedResumeFile {
  readonly extension: ApprovedResumeExtension;
  readonly mimeType: string;
  readonly sanitizedFilename: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly initialScanStatus: DocumentScanStatus;
}

export type ResumeValidationErrorCode =
  | 'FILE_EMPTY'
  | 'FILE_TOO_LARGE'
  | 'INVALID_FILENAME'
  | 'UNSUPPORTED_FILE_TYPE'
  | 'MIME_TYPE_MISMATCH'
  | 'INVALID_PDF_SIGNATURE'
  | 'INVALID_DOCX_ARCHIVE'
  | 'DOCX_SECURITY_LIMIT_EXCEEDED'
  | 'UNSAFE_XML_STRUCTURE';

export class ResumeFileValidationException extends Error {
  public readonly code: ResumeValidationErrorCode;

  constructor(code: ResumeValidationErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = new.target.name;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}
const PDF_MAGIC_PREFIX = Buffer.from('%PDF-', 'ascii');
const EOCD_SIGNATURE = 0x06054b50;
const CD_FILE_HEADER_SIGNATURE = 0x02014b50;
const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;

const REQUIRED_DOCX_ENTRIES = [
  '[content_types].xml',
  '_rels/.rels',
  'word/document.xml',
] as const;

interface ZipCentralDirectoryEntry {
  readonly name: string;
  readonly normalizedName: string;
  readonly compressionMethod: number;
  readonly crc32Value: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

/**
 * Sanitizes an untrusted original filename for metadata storage only.
 * Strips directory components, rejects null bytes/control characters, normalizes Unicode (NFC),
 * and enforces 1–255 characters.
 */
export function sanitizeOriginalFilename(rawFilename: string): string {
  if (typeof rawFilename !== 'string') {
    throw new ResumeFileValidationException(
      'INVALID_FILENAME',
      'Original filename must be a string.',
    );
  }
  if (hasControlCharacters(rawFilename)) {
    throw new ResumeFileValidationException(
      'INVALID_FILENAME',
      'Original filename must not contain control characters or null bytes.',
    );
  }

  // Strip any Unix or Windows path prefixes so only the leaf filename remains
  const normalizedSeparators = rawFilename.replace(/\\/g, '/');
  const lastSlash = normalizedSeparators.lastIndexOf('/');
  const leaf =
    lastSlash >= 0
      ? normalizedSeparators.slice(lastSlash + 1)
      : normalizedSeparators;

  const trimmed = leaf.normalize('NFC').trim();
  if (
    trimmed.length === 0 ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.length > MAX_ORIGINAL_FILENAME_LENGTH
  ) {
    throw new ResumeFileValidationException(
      'INVALID_FILENAME',
      `Original filename must be between 1 and ${MAX_ORIGINAL_FILENAME_LENGTH} valid characters.`,
    );
  }

  return trimmed;
}

function extractApprovedExtension(filename: string): ApprovedResumeExtension {
  const dotIdx = filename.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === filename.length - 1) {
    throw new ResumeFileValidationException(
      'UNSUPPORTED_FILE_TYPE',
      'Resume file must have a supported .pdf or .docx extension.',
    );
  }
  const ext = filename.slice(dotIdx + 1).toLowerCase();
  if (ext === 'pdf' || ext === 'docx') {
    return ext;
  }
  throw new ResumeFileValidationException(
    'UNSUPPORTED_FILE_TYPE',
    'Only .pdf and .docx resume files are supported.',
  );
}

function validatePdfSignature(buffer: Buffer): void {
  // Minimum viable PDF header is "%PDF-1.x" (8 bytes)
  if (buffer.length < 8) {
    throw new ResumeFileValidationException(
      'INVALID_PDF_SIGNATURE',
      'File is too short to contain a valid PDF signature.',
    );
  }
  if (!buffer.subarray(0, 5).equals(PDF_MAGIC_PREFIX)) {
    throw new ResumeFileValidationException(
      'INVALID_PDF_SIGNATURE',
      'File does not start with a valid PDF header signature.',
    );
  }
  const versionSlice = buffer.subarray(5, 8).toString('ascii');
  if (!/^[12]\.\d$/.test(versionSlice)) {
    throw new ResumeFileValidationException(
      'INVALID_PDF_SIGNATURE',
      'Unsupported or malformed PDF version header.',
    );
  }
}

function validateZipEntryPath(entryName: string): void {
  if (entryName.length === 0 || hasControlCharacters(entryName)) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX archive contains an empty or control-character entry path.',
    );
  }
  if (
    entryName.startsWith('/') ||
    entryName.startsWith('\\') ||
    entryName.includes('\\') ||
    /^[a-zA-Z]:/.test(entryName)
  ) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX archive contains an unsafe absolute or backslash entry path.',
    );
  }
  const segments = entryName.split('/');
  if (segments.some((seg) => seg === '..')) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX archive contains a path-traversal entry.',
    );
  }
}

function locateEocdOffset(buffer: Buffer): number {
  const minEocdSize = 22;
  if (buffer.length < minEocdSize) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'File is too short to be a valid ZIP/DOCX archive.',
    );
  }
  const maxCommentLen = 65535;
  const searchStart = Math.max(0, buffer.length - minEocdSize - maxCommentLen);
  for (let pos = buffer.length - minEocdSize; pos >= searchStart; pos -= 1) {
    if (buffer.readUInt32LE(pos) === EOCD_SIGNATURE) {
      const commentLen = buffer.readUInt16LE(pos + 20);
      if (pos + minEocdSize + commentLen === buffer.length) {
        return pos;
      }
    }
  }
  throw new ResumeFileValidationException(
    'INVALID_DOCX_ARCHIVE',
    'Invalid or corrupted ZIP/DOCX archive (EOCD record not found).',
  );
}

function extractEntryBytes(
  buffer: Buffer,
  entry: ZipCentralDirectoryEntry,
  maxBytes: number,
): Buffer {
  if (entry.localHeaderOffset + 30 > buffer.length) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX local file header is out of bounds.',
    );
  }
  if (
    buffer.readUInt32LE(entry.localHeaderOffset) !== LOCAL_FILE_HEADER_SIGNATURE
  ) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'Invalid DOCX local file header signature.',
    );
  }
  const localFlags = buffer.readUInt16LE(entry.localHeaderOffset + 6);
  if ((localFlags & 0x0001) !== 0) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'Encrypted DOCX archives are not supported.',
    );
  }
  const localNameLen = buffer.readUInt16LE(entry.localHeaderOffset + 26);
  const localExtraLen = buffer.readUInt16LE(entry.localHeaderOffset + 28);
  const localNameStart = entry.localHeaderOffset + 30;
  const dataStart = localNameStart + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compressedSize;

  if (dataEnd > buffer.length) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX entry compressed payload is truncated.',
    );
  }

  const localName = buffer
    .subarray(localNameStart, localNameStart + localNameLen)
    .toString('utf8');
  if (localName !== entry.name) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX local header filename does not match central directory.',
    );
  }

  const compressed = buffer.subarray(dataStart, dataEnd);
  let output: Buffer;

  if (entry.compressionMethod === 0) {
    if (compressed.length > maxBytes) {
      throw new ResumeFileValidationException(
        'DOCX_SECURITY_LIMIT_EXCEEDED',
        'DOCX entry exceeds maximum allowed uncompressed size.',
      );
    }
    output = Buffer.from(compressed);
  } else if (entry.compressionMethod === 8) {
    try {
      output = inflateRawSync(compressed, { maxOutputLength: maxBytes });
    } catch {
      throw new ResumeFileValidationException(
        'DOCX_SECURITY_LIMIT_EXCEEDED',
        'DOCX entry failed safe bounded decompression or exceeded size limit.',
      );
    }
  } else {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'Unsupported ZIP compression method in DOCX archive.',
    );
  }

  if (output.length !== entry.uncompressedSize) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX entry decompressed size does not match declared archive metadata.',
    );
  }

  if (crc32(output) !== entry.crc32Value) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX entry CRC-32 checksum verification failed.',
    );
  }

  return output;
}

function assertSafeXml(xmlText: string, label: string): void {
  if (
    /<!\s*DOCTYPE\b/i.test(xmlText) ||
    /<!\s*ENTITY\b/i.test(xmlText)
  ) {
    throw new ResumeFileValidationException(
      'UNSAFE_XML_STRUCTURE',
      `DOCX ${label} contains forbidden DOCTYPE or ENTITY declarations.`,
    );
  }
}

function validateDocxArchive(buffer: Buffer): void {
  const eocdOffset = locateEocdOffset(buffer);

  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const cdStartDisk = buffer.readUInt16LE(eocdOffset + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (
    diskNumber !== 0 ||
    cdStartDisk !== 0 ||
    entriesOnDisk !== totalEntries ||
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'Multi-disk or ZIP64 DOCX archives are not supported.',
    );
  }

  if (totalEntries === 0) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX archive contains no entries.',
    );
  }

  if (totalEntries > MAX_DOCX_ENTRY_COUNT) {
    throw new ResumeFileValidationException(
      'DOCX_SECURITY_LIMIT_EXCEEDED',
      `DOCX archive exceeds maximum allowed entry count (${MAX_DOCX_ENTRY_COUNT}).`,
    );
  }

  if (cdOffset + cdSize > eocdOffset) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX central directory bounds are corrupted.',
    );
  }

  let cursor = cdOffset;
  let totalUncompressed = 0;
  const seenNormalizedNames = new Set<string>();
  const entriesByNormalizedName = new Map<string, ZipCentralDirectoryEntry>();

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        'DOCX central directory entry is truncated.',
      );
    }
    if (buffer.readUInt32LE(cursor) !== CD_FILE_HEADER_SIGNATURE) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        'Invalid DOCX central directory header signature.',
      );
    }

    const flags = buffer.readUInt16LE(cursor + 8);
    if ((flags & 0x0001) !== 0) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        'Encrypted DOCX archives are not supported.',
      );
    }

    const compressionMethod = buffer.readUInt16LE(cursor + 10);
    if (compressionMethod !== 0 && compressionMethod !== 8) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        'Unsupported compression method inside DOCX archive.',
      );
    }

    const crc32Value = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    const entryEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (entryEnd > cdOffset + cdSize) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        'DOCX central directory entry metadata is out of bounds.',
      );
    }

    const name = buffer
      .subarray(cursor + 46, cursor + 46 + nameLen)
      .toString('utf8');
    validateZipEntryPath(name);

    const normalizedName = name.toLowerCase();
    if (seenNormalizedNames.has(normalizedName)) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        'DOCX archive contains duplicate entries.',
      );
    }
    seenNormalizedNames.add(normalizedName);

    // Reject macro-enabled VBA binaries disguised as DOCX
    if (
      normalizedName.endsWith('vbaproject.bin') ||
      normalizedName.includes('word/vbadata.xml')
    ) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        'Macro-enabled Word documents are not permitted.',
      );
    }

    if (uncompressedSize > MAX_DOCX_ENTRY_UNCOMPRESSED_BYTES) {
      throw new ResumeFileValidationException(
        'DOCX_SECURITY_LIMIT_EXCEEDED',
        'DOCX entry exceeds per-entry uncompressed size limit.',
      );
    }

    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new ResumeFileValidationException(
        'DOCX_SECURITY_LIMIT_EXCEEDED',
        'DOCX archive exceeds total uncompressed size limit.',
      );
    }

    if (
      uncompressedSize > MAX_DOCX_EXPANSION_CHECK_MIN_BYTES &&
      uncompressedSize / Math.max(compressedSize, 1) > MAX_DOCX_EXPANSION_RATIO
    ) {
      throw new ResumeFileValidationException(
        'DOCX_SECURITY_LIMIT_EXCEEDED',
        'DOCX entry exceeds maximum allowed compression expansion ratio.',
      );
    }

    entriesByNormalizedName.set(normalizedName, {
      name,
      normalizedName,
      compressionMethod,
      crc32Value,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });

    cursor = entryEnd;
  }

  for (const required of REQUIRED_DOCX_ENTRIES) {
    if (!entriesByNormalizedName.has(required)) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        `DOCX archive is missing mandatory OOXML structure (${required}).`,
      );
    }
  }

  // Extract and inspect the 3 mandatory OOXML XML parts in memory (bounded)
  const contentTypesXml = extractEntryBytes(
    buffer,
    entriesByNormalizedName.get('[content_types].xml')!,
    MAX_DOCX_XML_INSPECTION_BYTES,
  ).toString('utf8');
  assertSafeXml(contentTypesXml, '[Content_Types].xml');

  if (
    !contentTypesXml.includes('<Types') ||
    !contentTypesXml.includes(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
    )
  ) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX [Content_Types].xml does not declare a valid WordprocessingML main document.',
    );
  }
  if (/macroEnabled/i.test(contentTypesXml)) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'Macro-enabled Word content types are not permitted.',
    );
  }

  const relsXml = extractEntryBytes(
    buffer,
    entriesByNormalizedName.get('_rels/.rels')!,
    MAX_DOCX_XML_INSPECTION_BYTES,
  ).toString('utf8');
  assertSafeXml(relsXml, '_rels/.rels');

  if (
    !relsXml.includes('<Relationships') ||
    !relsXml.includes(
      'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
    ) ||
    !/Target\s*=\s*["']\/?word\/document\.xml["']/i.test(relsXml)
  ) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX _rels/.rels does not contain a valid officeDocument relationship to word/document.xml.',
    );
  }
  if (/TargetMode\s*=\s*["']External["']/i.test(relsXml)) {
    throw new ResumeFileValidationException(
      'UNSAFE_XML_STRUCTURE',
      'DOCX package relationships must not declare external targets.',
    );
  }

  const documentXml = extractEntryBytes(
    buffer,
    entriesByNormalizedName.get('word/document.xml')!,
    MAX_DOCX_XML_INSPECTION_BYTES,
  ).toString('utf8');
  assertSafeXml(documentXml, 'word/document.xml');

  if (
    !documentXml.includes(
      'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
    ) ||
    !/<(?:\w+:)?document\b/.test(documentXml) ||
    !/<(?:\w+:)?body\b/.test(documentXml)
  ) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX word/document.xml is not a valid WordprocessingML document.',
    );
  }
}

/**
 * Validates candidate resume files (PDF and DOCX) using actual byte content,
 * signature/OOXML structural verification, archive safety thresholds, and filename sanitization.
 * Note: This is format/structure validation only — NOT antivirus scanning (Stage 4F).
 */
@Injectable()
export class ResumeFileValidator {
  public validate(input: ResumeFileValidationInput): ValidatedResumeFile {
    if (!(input.content instanceof Uint8Array)) {
      throw new ResumeFileValidationException(
        'FILE_EMPTY',
        'Resume content must be provided as a Uint8Array.',
      );
    }

    const sizeBytes = input.content.byteLength;
    if (sizeBytes === 0) {
      throw new ResumeFileValidationException(
        'FILE_EMPTY',
        'Resume file cannot be empty.',
      );
    }
    if (sizeBytes > MAX_RESUME_SIZE_BYTES) {
      throw new ResumeFileValidationException(
        'FILE_TOO_LARGE',
        `Resume file exceeds maximum allowed size of ${MAX_RESUME_SIZE_BYTES} bytes.`,
      );
    }

    const sanitizedFilename = sanitizeOriginalFilename(input.originalFilename);
    const extension = extractApprovedExtension(sanitizedFilename);
    const expectedMime = APPROVED_RESUME_MIME_TYPES[extension];
    const normalizedDeclaredMime = (input.declaredMimeType ?? '')
      .trim()
      .toLowerCase();

    if (normalizedDeclaredMime !== expectedMime) {
      throw new ResumeFileValidationException(
        'MIME_TYPE_MISMATCH',
        'Declared MIME type does not match the resume file extension.',
      );
    }

    const buffer = Buffer.from(
      input.content.buffer,
      input.content.byteOffset,
      input.content.byteLength,
    );

    if (extension === 'pdf') {
      validatePdfSignature(buffer);
    } else {
      validateDocxArchive(buffer);
    }

    const sha256 = computeSha256Hex(input.content);

    return {
      extension,
      mimeType: expectedMime,
      sanitizedFilename,
      sizeBytes,
      sha256,
      initialScanStatus: 'PENDING',
    };
  }
}
