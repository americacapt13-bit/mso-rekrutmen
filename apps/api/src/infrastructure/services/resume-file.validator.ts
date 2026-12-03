import { Injectable } from '@nestjs/common';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { crc32 } from 'node:zlib';
import * as yauzl from 'yauzl';
import { DocumentScanStatus } from '../../application/ports';
import { computeSha256Hex } from './file-checksum.util';

export const MAX_RESUME_SIZE_BYTES = 5 * 1024 * 1024; // 5,242,880 bytes
export const MAX_ORIGINAL_FILENAME_LENGTH = 255;

// Explicit DOCX archive safety thresholds (preserved per PO-4B.5-01 / Section 6.5)
export const MAX_DOCX_ENTRY_COUNT = 200;
export const MAX_DOCX_ENTRY_UNCOMPRESSED_BYTES = 10 * 1024 * 1024; // 10 MiB per entry
export const MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES = 25 * 1024 * 1024; // 25 MiB total
export const MAX_DOCX_EXPANSION_RATIO = 100;
export const MAX_DOCX_EXPANSION_CHECK_MIN_BYTES = 1024;
export const MAX_DOCX_XML_INSPECTION_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_DOCX_XML_NESTING_DEPTH = 64;
export const MAX_DOCX_XML_ELEMENT_COUNT = 50_000;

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

const PDF_MAGIC_PREFIX = Buffer.from('%PDF-', 'ascii');
const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const DATA_DESCRIPTOR_SIGNATURE = 0x08074b50;
const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50;

const NS_CONTENT_TYPES =
  'http://schemas.openxmlformats.org/package/2006/content-types';
const NS_RELATIONSHIPS =
  'http://schemas.openxmlformats.org/package/2006/relationships';
const NS_WORDPROCESSINGML =
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL_TYPE_OFFICE_DOCUMENT =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const CONTENT_TYPE_MAIN_DOCUMENT =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';

const REQUIRED_DOCX_XML_PARTS = new Set<string>([
  '[content_types].xml',
  '_rels/.rels',
  'word/document.xml',
]);

const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });
const UTF16LE_FATAL_DECODER = new TextDecoder('utf-16le', { fatal: true });
const UTF16BE_FATAL_DECODER = new TextDecoder('utf-16be', { fatal: true });

const SAFE_XML_PARSER = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: false,
  parseTagValue: false,
  processEntities: false,
  allowBooleanAttributes: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  commentPropName: '#comment',
  cdataPropName: '#cdata',
  trimValues: false,
});

interface ByteRange {
  readonly start: number;
  readonly end: number;
}

interface ParsedXmlElement {
  readonly localName: string;
  readonly namespaceUri: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly children: readonly ParsedXmlElement[];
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
      'DOCX archive contains an unsafe absolute, drive-relative, or backslash entry path.',
    );
  }
  const segments = entryName.split('/');
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const isTrailingSlash = i === segments.length - 1 && seg === '';
    if (seg === '..' || seg === '.' || (!isTrailingSlash && seg === '')) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        'DOCX archive contains a path-traversal or ambiguous entry path.',
      );
    }
  }
}

function assertSingleDiskStandardZipContainer(buffer: Buffer): number {
  const minEocdSize = 22;
  if (buffer.length < 30 + minEocdSize) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'File is too short to be a valid ZIP/DOCX archive.',
    );
  }
  if (buffer.readUInt32LE(0) !== LOCAL_FILE_HEADER_SIGNATURE) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX file does not begin with a valid ZIP local file header signature.',
    );
  }

  const maxCommentLen = 65535;
  const searchStart = Math.max(0, buffer.length - minEocdSize - maxCommentLen);
  let eocdOffset = -1;
  for (let pos = buffer.length - minEocdSize; pos >= searchStart; pos -= 1) {
    if (buffer.readUInt32LE(pos) === EOCD_SIGNATURE) {
      const commentLen = buffer.readUInt16LE(pos + 20);
      if (pos + minEocdSize + commentLen === buffer.length) {
        eocdOffset = pos;
        break;
      }
    }
  }

  if (eocdOffset < 0) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'Invalid or corrupted ZIP/DOCX archive (EOCD record not found).',
    );
  }

  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const cdStartDisk = buffer.readUInt16LE(eocdOffset + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  // Reject multi-disk and ZIP64 archives (intentionally unsupported for <= 5 MiB resumes)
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

  if (
    eocdOffset >= 20 &&
    buffer.readUInt32LE(eocdOffset - 20) === ZIP64_EOCD_LOCATOR_SIGNATURE
  ) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'ZIP64 DOCX archives are not supported.',
    );
  }

  if (cdOffset + cdSize > eocdOffset) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX central directory bounds are corrupted.',
    );
  }

  return cdOffset;
}

/**
 * Bounded supplementary local-header verification to guarantee central-vs-local
 * parity (filename, compression method, general-purpose flags) and exact entry byte
 * bounds for overlap detection (not directly exposed by yauzl).
 */
function verifyLocalHeaderAndComputeRange(
  buffer: Buffer,
  entry: yauzl.Entry,
  rawNameBytes: Buffer,
  centralDirectoryOffset: number,
): ByteRange {
  const offset = entry.relativeOffsetOfLocalHeader;
  if (offset < 0 || offset + 30 > centralDirectoryOffset) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX local file header offset is out of bounds.',
    );
  }
  if (buffer.readUInt32LE(offset) !== LOCAL_FILE_HEADER_SIGNATURE) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'Invalid DOCX local file header signature.',
    );
  }

  const localFlags = buffer.readUInt16LE(offset + 6);
  const localMethod = buffer.readUInt16LE(offset + 8);
  const localCrc = buffer.readUInt32LE(offset + 14);
  const localCompSize = buffer.readUInt32LE(offset + 18);
  const localUncompSize = buffer.readUInt32LE(offset + 22);
  const localNameLen = buffer.readUInt16LE(offset + 26);
  const localExtraLen = buffer.readUInt16LE(offset + 28);

  if (localFlags !== entry.generalPurposeBitFlag) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX local header flags do not match central directory.',
    );
  }
  if (localMethod !== entry.compressionMethod) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX local header compression method does not match central directory.',
    );
  }

  const hasDataDescriptor = (localFlags & 0x0008) !== 0;
  if (!hasDataDescriptor) {
    if (localCrc !== entry.crc32) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        'DOCX local header CRC-32 does not match central directory.',
      );
    }
    if (localCompSize !== entry.compressedSize) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        'DOCX local header compressed size does not match central directory.',
      );
    }
    if (localUncompSize !== entry.uncompressedSize) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        'DOCX local header uncompressed size does not match central directory.',
      );
    }
  } else {
    // When bit 3 (data descriptor) is set, local header CRC/sizes must be 0 placeholders or match CD
    if (
      (localCrc !== 0 && localCrc !== entry.crc32) ||
      (localCompSize !== 0 && localCompSize !== entry.compressedSize) ||
      (localUncompSize !== 0 && localUncompSize !== entry.uncompressedSize)
    ) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        'DOCX local header metadata conflicts with central directory under data descriptor mode.',
      );
    }
  }

  const localNameStart = offset + 30;
  const localNameEnd = localNameStart + localNameLen;
  if (localNameEnd > centralDirectoryOffset) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX local header filename exceeds archive bounds.',
    );
  }
  if (!buffer.subarray(localNameStart, localNameEnd).equals(rawNameBytes)) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX local header filename does not match central directory.',
    );
  }

  const dataStart = localNameEnd + localExtraLen;
  let entryEnd = dataStart + entry.compressedSize;
  if (entryEnd > centralDirectoryOffset) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX entry compressed payload exceeds archive bounds.',
    );
  }

  // Verify trailing data descriptor (bit 3 = 0x0008):
  // Supports both signed (16-byte: 0x08074b50 + crc32 + compSize + uncompSize)
  // and unsigned (12-byte: crc32 + compSize + uncompSize) descriptors.
  if (hasDataDescriptor) {
    const hasSig =
      entryEnd + 4 <= centralDirectoryOffset &&
      buffer.readUInt32LE(entryEnd) === DATA_DESCRIPTOR_SIGNATURE;

    if (hasSig) {
      if (entryEnd + 16 > centralDirectoryOffset) {
        throw new ResumeFileValidationException(
          'INVALID_DOCX_ARCHIVE',
          'DOCX signed data descriptor is truncated.',
        );
      }
      const ddCrc = buffer.readUInt32LE(entryEnd + 4);
      const ddCompSize = buffer.readUInt32LE(entryEnd + 8);
      const ddUncompSize = buffer.readUInt32LE(entryEnd + 12);
      if (
        ddCrc !== entry.crc32 ||
        ddCompSize !== entry.compressedSize ||
        ddUncompSize !== entry.uncompressedSize
      ) {
        throw new ResumeFileValidationException(
          'INVALID_DOCX_ARCHIVE',
          'DOCX signed data descriptor metadata does not match central directory.',
        );
      }
      entryEnd += 16;
    } else {
      if (entryEnd + 12 > centralDirectoryOffset) {
        throw new ResumeFileValidationException(
          'INVALID_DOCX_ARCHIVE',
          'DOCX unsigned data descriptor is truncated.',
        );
      }
      const ddCrc = buffer.readUInt32LE(entryEnd);
      const ddCompSize = buffer.readUInt32LE(entryEnd + 4);
      const ddUncompSize = buffer.readUInt32LE(entryEnd + 8);
      if (
        ddCrc !== entry.crc32 ||
        ddCompSize !== entry.compressedSize ||
        ddUncompSize !== entry.uncompressedSize
      ) {
        throw new ResumeFileValidationException(
          'INVALID_DOCX_ARCHIVE',
          'DOCX unsigned data descriptor metadata does not match central directory.',
        );
      }
      entryEnd += 12;
    }
  }

  return { start: offset, end: entryEnd };
}

function assertNoOverlappingEntryRanges(ranges: readonly ByteRange[]): void {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (prev && curr && curr.start < prev.end) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        'DOCX archive contains overlapping entry byte ranges.',
      );
    }
  }
}

function openYauzlFromBuffer(buffer: Buffer): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(
      buffer,
      {
        lazyEntries: true,
        autoClose: false,
        decodeStrings: false,
        validateEntrySizes: true,
      },
      (err, zipfile) => {
        if (err || !zipfile) {
          reject(
            new ResumeFileValidationException(
              'INVALID_DOCX_ARCHIVE',
              'Invalid or corrupted ZIP/DOCX archive.',
            ),
          );
          return;
        }
        resolve(zipfile);
      },
    );
  });
}

function streamAndVerifyEntry(
  zipfile: yauzl.ZipFile,
  entry: yauzl.Entry,
  shouldBufferXml: boolean,
  totalBytesBeforeEntry: number,
): Promise<{
  readonly actualBytes: number;
  readonly xmlBuffer?: Buffer;
}> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finishError = (err: ResumeFileValidationException) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    zipfile.openReadStream(entry, (err, readStream) => {
      if (err || !readStream) {
        finishError(
          new ResumeFileValidationException(
            'INVALID_DOCX_ARCHIVE',
            'Failed to open DOCX archive entry stream.',
          ),
        );
        return;
      }

      let actualEntryBytes = 0;
      let runningCrc = 0;
      const xmlChunks: Buffer[] = [];

      const abortStream = (validationErr: ResumeFileValidationException) => {
        readStream.destroy();
        finishError(validationErr);
      };

      readStream.on('data', (chunk: Buffer) => {
        if (settled) {
          return;
        }
        actualEntryBytes += chunk.length;
        const aggregateBytes = totalBytesBeforeEntry + actualEntryBytes;

        if (actualEntryBytes > MAX_DOCX_ENTRY_UNCOMPRESSED_BYTES) {
          abortStream(
            new ResumeFileValidationException(
              'DOCX_SECURITY_LIMIT_EXCEEDED',
              'DOCX entry exceeds maximum allowed uncompressed byte limit.',
            ),
          );
          return;
        }
        if (aggregateBytes > MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES) {
          abortStream(
            new ResumeFileValidationException(
              'DOCX_SECURITY_LIMIT_EXCEEDED',
              'DOCX archive exceeds total uncompressed byte limit.',
            ),
          );
          return;
        }
        if (
          actualEntryBytes > MAX_DOCX_EXPANSION_CHECK_MIN_BYTES &&
          actualEntryBytes / Math.max(entry.compressedSize, 1) >
            MAX_DOCX_EXPANSION_RATIO
        ) {
          abortStream(
            new ResumeFileValidationException(
              'DOCX_SECURITY_LIMIT_EXCEEDED',
              'DOCX entry exceeds maximum allowed compression expansion ratio.',
            ),
          );
          return;
        }
        if (shouldBufferXml) {
          if (actualEntryBytes > MAX_DOCX_XML_INSPECTION_BYTES) {
            abortStream(
              new ResumeFileValidationException(
                'DOCX_SECURITY_LIMIT_EXCEEDED',
                'DOCX XML part exceeds maximum allowed inspection size.',
              ),
            );
            return;
          }
          xmlChunks.push(Buffer.from(chunk));
        }

        runningCrc = crc32(chunk, runningCrc);
      });

      readStream.on('error', () => {
        finishError(
          new ResumeFileValidationException(
            'INVALID_DOCX_ARCHIVE',
            'DOCX entry failed bounded decompression.',
          ),
        );
      });

      readStream.on('end', () => {
        if (settled) {
          return;
        }
        if (actualEntryBytes !== entry.uncompressedSize) {
          finishError(
            new ResumeFileValidationException(
              'INVALID_DOCX_ARCHIVE',
              'DOCX entry actual decompressed size does not match archive metadata.',
            ),
          );
          return;
        }
        if (runningCrc !== entry.crc32) {
          finishError(
            new ResumeFileValidationException(
              'INVALID_DOCX_ARCHIVE',
              'DOCX entry CRC-32 checksum verification failed.',
            ),
          );
          return;
        }
        settled = true;
        resolve({
          actualBytes: actualEntryBytes,
          xmlBuffer: shouldBufferXml ? Buffer.concat(xmlChunks) : undefined,
        });
      });
    });
  });
}

function decodeXmlBuffer(rawBuffer: Buffer, partLabel: string): string {
  if (rawBuffer.length === 0) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      `DOCX ${partLabel} is empty.`,
    );
  }
  if (rawBuffer.length > MAX_DOCX_XML_INSPECTION_BYTES) {
    throw new ResumeFileValidationException(
      'DOCX_SECURITY_LIMIT_EXCEEDED',
      `DOCX ${partLabel} exceeds maximum XML inspection size.`,
    );
  }

  let detectedEncoding: 'utf-8' | 'utf-16le' | 'utf-16be' = 'utf-8';
  let payload: Uint8Array = rawBuffer;

  if (
    rawBuffer.length >= 3 &&
    rawBuffer[0] === 0xef &&
    rawBuffer[1] === 0xbb &&
    rawBuffer[2] === 0xbf
  ) {
    detectedEncoding = 'utf-8';
    payload = rawBuffer.subarray(3);
  } else if (
    rawBuffer.length >= 2 &&
    rawBuffer[0] === 0xff &&
    rawBuffer[1] === 0xfe
  ) {
    detectedEncoding = 'utf-16le';
    payload = rawBuffer.subarray(2);
  } else if (
    rawBuffer.length >= 2 &&
    rawBuffer[0] === 0xfe &&
    rawBuffer[1] === 0xff
  ) {
    detectedEncoding = 'utf-16be';
    payload = rawBuffer.subarray(2);
  }

  let xmlText: string;
  try {
    if (detectedEncoding === 'utf-16le') {
      xmlText = UTF16LE_FATAL_DECODER.decode(payload);
    } else if (detectedEncoding === 'utf-16be') {
      xmlText = UTF16BE_FATAL_DECODER.decode(payload);
    } else {
      xmlText = UTF8_FATAL_DECODER.decode(payload);
    }
  } catch {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      `DOCX ${partLabel} contains invalid character encoding bytes.`,
    );
  }

  // Verify XML declaration encoding compatibility (reject conflicting or unsupported encodings)
  const declMatch = /^\s*<\?xml\b([^?]*)\?>/i.exec(xmlText);
  if (declMatch && declMatch[1]) {
    const encMatch = /\bencoding\s*=\s*["']([^"']+)["']/i.exec(declMatch[1]);
    if (encMatch && encMatch[1]) {
      const declared = encMatch[1].trim().toLowerCase();
      const utf8Compatible =
        detectedEncoding === 'utf-8' &&
        (declared === 'utf-8' || declared === 'utf8' || declared === 'us-ascii');
      const utf16Compatible =
        (detectedEncoding === 'utf-16le' || detectedEncoding === 'utf-16be') &&
        (declared === 'utf-16' ||
          declared === 'utf16' ||
          declared === detectedEncoding);
      if (!utf8Compatible && !utf16Compatible) {
        throw new ResumeFileValidationException(
          'INVALID_DOCX_ARCHIVE',
          `DOCX ${partLabel} has an unsupported or conflicting XML encoding declaration.`,
        );
      }
    }
  }

  return xmlText;
}

function buildNamespaceResolvedElement(
  rawNode: Record<string, unknown>,
  parentScope: ReadonlyMap<string, string>,
  depth: number,
  partLabel: string,
): ParsedXmlElement | null {
  if (depth > MAX_DOCX_XML_NESTING_DEPTH) {
    throw new ResumeFileValidationException(
      'DOCX_SECURITY_LIMIT_EXCEEDED',
      `DOCX ${partLabel} exceeds maximum XML nesting depth.`,
    );
  }

  const tagKey = Object.keys(rawNode).find(
    (k) =>
      k !== ':@' &&
      k !== '#text' &&
      k !== '#comment' &&
      k !== '#cdata' &&
      !k.startsWith('?'),
  );
  if (!tagKey) {
    return null;
  }

  const rawAttrs = (rawNode[':@'] as Record<string, unknown> | undefined) ?? {};
  const scope = new Map<string, string>(parentScope);
  const attributes = new Map<string, string>();

  // First pass: register xmlns declarations in this element's scope
  for (const [attrKey, attrVal] of Object.entries(rawAttrs)) {
    if (!attrKey.startsWith('@_') || typeof attrVal !== 'string') {
      continue;
    }
    const attrName = attrKey.slice(2);
    if (attrName === 'xmlns') {
      scope.set('', attrVal);
    } else if (attrName.startsWith('xmlns:')) {
      const prefix = attrName.slice('xmlns:'.length);
      if (prefix.length === 0) {
        throw new ResumeFileValidationException(
          'INVALID_DOCX_ARCHIVE',
          `DOCX ${partLabel} contains an empty XML namespace prefix declaration.`,
        );
      }
      scope.set(prefix, attrVal);
    }
  }

  // Second pass: validate prefixed attributes and collect regular attributes
  for (const [attrKey, attrVal] of Object.entries(rawAttrs)) {
    if (!attrKey.startsWith('@_') || typeof attrVal !== 'string') {
      continue;
    }
    const attrName = attrKey.slice(2);
    if (attrName === 'xmlns' || attrName.startsWith('xmlns:')) {
      continue;
    }
    const colonIdx = attrName.indexOf(':');
    if (colonIdx > 0) {
      const attrPrefix = attrName.slice(0, colonIdx);
      if (attrPrefix !== 'xml' && !scope.has(attrPrefix)) {
        throw new ResumeFileValidationException(
          'INVALID_DOCX_ARCHIVE',
          `DOCX ${partLabel} contains an attribute with an undeclared XML namespace prefix.`,
        );
      }
    }
    attributes.set(attrName, attrVal);
  }

  // Resolve element QName against the active lexical namespace scope
  let localName: string;
  let namespaceUri: string;
  const tagColonIdx = tagKey.indexOf(':');
  if (tagColonIdx >= 0) {
    const prefix = tagKey.slice(0, tagColonIdx);
    localName = tagKey.slice(tagColonIdx + 1);
    if (prefix.length === 0 || localName.length === 0) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        `DOCX ${partLabel} contains a malformed XML qualified element name.`,
      );
    }
    const boundUri = scope.get(prefix);
    if (boundUri === undefined || boundUri.length === 0) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        `DOCX ${partLabel} references an undeclared XML namespace prefix.`,
      );
    }
    namespaceUri = boundUri;
  } else {
    localName = tagKey;
    namespaceUri = scope.get('') ?? '';
  }

  const rawChildren = rawNode[tagKey];
  const children: ParsedXmlElement[] = [];
  if (Array.isArray(rawChildren)) {
    for (const childNode of rawChildren) {
      if (childNode && typeof childNode === 'object') {
        const parsedChild = buildNamespaceResolvedElement(
          childNode as Record<string, unknown>,
          scope,
          depth + 1,
          partLabel,
        );
        if (parsedChild !== null) {
          children.push(parsedChild);
        }
      }
    }
  }

  return {
    localName,
    namespaceUri,
    attributes,
    children,
  };
}

/**
 * Linear-time O(N) pre-parse XML structural complexity guard protecting fast-xml-parser
 * from deeply nested or element-flooded XML payloads before full parsing begins.
 */
function assertXmlStructuralComplexityWithinLimits(
  xmlText: string,
  partLabel: string,
): void {
  let depth = 0;
  let elementCount = 0;
  let i = 0;
  const len = xmlText.length;

  while (i < len) {
    const lt = xmlText.indexOf('<', i);
    if (lt === -1) {
      break;
    }

    if (xmlText.startsWith('<!--', lt)) {
      const endComment = xmlText.indexOf('-->', lt + 4);
      if (endComment === -1) break;
      i = endComment + 3;
      continue;
    }
    if (xmlText.startsWith('<![CDATA[', lt)) {
      const endCdata = xmlText.indexOf(']]>', lt + 9);
      if (endCdata === -1) break;
      i = endCdata + 3;
      continue;
    }
    if (xmlText.startsWith('<?', lt)) {
      const endPi = xmlText.indexOf('?>', lt + 2);
      if (endPi === -1) break;
      i = endPi + 2;
      continue;
    }

    // Scan to closing '>' while skipping quoted attribute strings
    let j = lt + 1;
    let quote: string | null = null;
    while (j < len) {
      const ch = xmlText[j];
      if (quote !== null) {
        if (ch === quote) {
          quote = null;
        }
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j += 1;
    }
    if (j >= len) {
      break;
    }

    const nextChar = xmlText[lt + 1];
    if (nextChar === '/') {
      depth = Math.max(0, depth - 1);
    } else if (nextChar !== '!' && nextChar !== '?') {
      elementCount += 1;
      if (elementCount > MAX_DOCX_XML_ELEMENT_COUNT) {
        throw new ResumeFileValidationException(
          'DOCX_SECURITY_LIMIT_EXCEEDED',
          `DOCX ${partLabel} exceeds maximum XML element count.`,
        );
      }
      const isSelfClosing = xmlText[j - 1] === '/';
      if (!isSelfClosing) {
        depth += 1;
        if (depth > MAX_DOCX_XML_NESTING_DEPTH) {
          throw new ResumeFileValidationException(
            'DOCX_SECURITY_LIMIT_EXCEEDED',
            `DOCX ${partLabel} exceeds maximum XML nesting depth.`,
          );
        }
      }
    }

    i = j + 1;
  }
}

function parseAndValidateXmlRoot(
  rawBuffer: Buffer,
  partLabel: string,
): ParsedXmlElement {
  const xmlText = decodeXmlBuffer(rawBuffer, partLabel);

  // Bounded pre-parser security checks: reject DTD/ENTITY and excessive nesting/elements BEFORE parsing
  if (/<!\s*DOCTYPE\b/i.test(xmlText) || /<!\s*ENTITY\b/i.test(xmlText)) {
    throw new ResumeFileValidationException(
      'UNSAFE_XML_STRUCTURE',
      `DOCX ${partLabel} contains forbidden DOCTYPE or ENTITY declarations.`,
    );
  }
  assertXmlStructuralComplexityWithinLimits(xmlText, partLabel);

  // Strict XML well-formedness check (rejects unclosed tags, duplicate attributes, malformed syntax)
  const validationResult = XMLValidator.validate(xmlText, {
    allowBooleanAttributes: false,
  });
  if (validationResult !== true) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      `DOCX ${partLabel} is not well-formed XML.`,
    );
  }

  let parsedTree: unknown;
  try {
    parsedTree = SAFE_XML_PARSER.parse(xmlText);
  } catch {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      `DOCX ${partLabel} failed safe XML parsing.`,
    );
  }

  if (!Array.isArray(parsedTree)) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      `DOCX ${partLabel} did not produce a valid XML document tree.`,
    );
  }

  const rootElements: ParsedXmlElement[] = [];
  for (const node of parsedTree) {
    if (node && typeof node === 'object') {
      const el = buildNamespaceResolvedElement(
        node as Record<string, unknown>,
        new Map<string, string>(),
        1,
        partLabel,
      );
      if (el !== null) {
        rootElements.push(el);
      }
    }
  }

  if (rootElements.length !== 1 || !rootElements[0]) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      `DOCX ${partLabel} must contain exactly one XML root element.`,
    );
  }

  return rootElements[0];
}

function normalizeOoxmlPartTarget(rawTarget: string): string {
  const trimmed = rawTarget.trim();
  if (
    trimmed.length === 0 ||
    hasControlCharacters(trimmed) ||
    trimmed.includes('\\') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
  ) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX relationship contains an unsafe or non-internal target path.',
    );
  }
  const withoutLeadingSlash = trimmed.startsWith('/')
    ? trimmed.slice(1)
    : trimmed;
  validateZipEntryPath(withoutLeadingSlash);
  return withoutLeadingSlash.toLowerCase();
}

function validateOoxmlSemanticStructure(
  xmlBuffers: ReadonlyMap<string, Buffer>,
): void {
  const contentTypesBuf = xmlBuffers.get('[content_types].xml');
  const relsBuf = xmlBuffers.get('_rels/.rels');
  const documentBuf = xmlBuffers.get('word/document.xml');

  if (!contentTypesBuf || !relsBuf || !documentBuf) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX archive is missing one or more mandatory OOXML parts.',
    );
  }

  // 1. Validate [Content_Types].xml
  const typesRoot = parseAndValidateXmlRoot(
    contentTypesBuf,
    '[Content_Types].xml',
  );
  if (
    typesRoot.localName !== 'Types' ||
    typesRoot.namespaceUri !== NS_CONTENT_TYPES
  ) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX [Content_Types].xml does not declare a valid package Types root element.',
    );
  }

  const overridesByPart = new Map<string, string>();
  for (const child of typesRoot.children) {
    if (child.namespaceUri !== NS_CONTENT_TYPES) {
      continue;
    }
    const contentType = child.attributes.get('ContentType') ?? '';
    if (/macroEnabled|vbaProject/i.test(contentType)) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        'Macro-enabled Word content types are not permitted.',
      );
    }
    if (child.localName === 'Override') {
      const partNameRaw = child.attributes.get('PartName');
      if (!partNameRaw || !contentType) {
        continue;
      }
      const normalizedPart = normalizeOoxmlPartTarget(partNameRaw);
      if (overridesByPart.has(normalizedPart)) {
        throw new ResumeFileValidationException(
          'INVALID_DOCX_ARCHIVE',
          'DOCX [Content_Types].xml contains conflicting duplicate Override declarations.',
        );
      }
      overridesByPart.set(normalizedPart, contentType);
    }
  }

  // 2. Validate _rels/.rels
  const relsRoot = parseAndValidateXmlRoot(relsBuf, '_rels/.rels');
  if (
    relsRoot.localName !== 'Relationships' ||
    relsRoot.namespaceUri !== NS_RELATIONSHIPS
  ) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX _rels/.rels does not declare a valid Relationships root element.',
    );
  }

  let officeDocTarget: string | null = null;
  for (const child of relsRoot.children) {
    if (
      child.namespaceUri !== NS_RELATIONSHIPS ||
      child.localName !== 'Relationship'
    ) {
      continue;
    }
    const targetMode = child.attributes.get('TargetMode');
    if (targetMode && targetMode.trim().toLowerCase() === 'external') {
      throw new ResumeFileValidationException(
        'UNSAFE_XML_STRUCTURE',
        'DOCX package relationships must not declare external targets.',
      );
    }

    const relType = child.attributes.get('Type');
    if (relType === REL_TYPE_OFFICE_DOCUMENT) {
      if (officeDocTarget !== null) {
        throw new ResumeFileValidationException(
          'INVALID_DOCX_ARCHIVE',
          'DOCX _rels/.rels contains conflicting officeDocument relationships.',
        );
      }
      const rawTarget = child.attributes.get('Target');
      if (!rawTarget) {
        throw new ResumeFileValidationException(
          'INVALID_DOCX_ARCHIVE',
          'DOCX officeDocument relationship is missing a Target attribute.',
        );
      }
      officeDocTarget = normalizeOoxmlPartTarget(rawTarget);
    }
  }

  if (officeDocTarget !== 'word/document.xml') {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX _rels/.rels does not contain a valid internal officeDocument relationship to word/document.xml.',
    );
  }

  // Cross-check: [Content_Types].xml MUST associate word/document.xml with the main document content type
  const mainDocContentType = overridesByPart.get(officeDocTarget);
  if (mainDocContentType !== CONTENT_TYPE_MAIN_DOCUMENT) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX [Content_Types].xml does not associate word/document.xml with the WordprocessingML main document content type.',
    );
  }

  // 3. Validate word/document.xml
  const docRoot = parseAndValidateXmlRoot(documentBuf, 'word/document.xml');
  if (
    docRoot.localName !== 'document' ||
    docRoot.namespaceUri !== NS_WORDPROCESSINGML
  ) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX word/document.xml does not declare a valid WordprocessingML document root.',
    );
  }

  const hasBody = docRoot.children.some(
    (child) =>
      child.localName === 'body' &&
      child.namespaceUri === NS_WORDPROCESSINGML,
  );
  if (!hasBody) {
    throw new ResumeFileValidationException(
      'INVALID_DOCX_ARCHIVE',
      'DOCX word/document.xml is missing a valid WordprocessingML body element.',
    );
  }
}

async function validateDocxArchive(buffer: Buffer): Promise<void> {
  const cdOffset = assertSingleDiskStandardZipContainer(buffer);
  const zipfile = await openYauzlFromBuffer(buffer);

  try {
    if (zipfile.entryCount === 0) {
      throw new ResumeFileValidationException(
        'INVALID_DOCX_ARCHIVE',
        'DOCX archive contains no entries.',
      );
    }
    if (zipfile.entryCount > MAX_DOCX_ENTRY_COUNT) {
      throw new ResumeFileValidationException(
        'DOCX_SECURITY_LIMIT_EXCEEDED',
        `DOCX archive exceeds maximum allowed entry count (${MAX_DOCX_ENTRY_COUNT}).`,
      );
    }

    const seenNormalizedNames = new Set<string>();
    const entryRanges: ByteRange[] = [];
    const xmlBuffers = new Map<string, Buffer>();
    let processedEntries = 0;
    let totalActualUncompressed = 0;
    let totalDeclaredUncompressed = 0;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        if (err instanceof ResumeFileValidationException) {
          reject(err);
        } else {
          reject(
            new ResumeFileValidationException(
              'INVALID_DOCX_ARCHIVE',
              'DOCX archive failed structural validation.',
            ),
          );
        }
      };

      zipfile.on('error', fail);
      zipfile.on('end', () => {
        if (settled) return;
        settled = true;
        resolve();
      });

      zipfile.on('entry', (entry: yauzl.Entry) => {
        if (settled) {
          return;
        }

        void (async () => {
          processedEntries += 1;
          if (processedEntries > MAX_DOCX_ENTRY_COUNT) {
            throw new ResumeFileValidationException(
              'DOCX_SECURITY_LIMIT_EXCEEDED',
              `DOCX archive exceeds maximum allowed entry count (${MAX_DOCX_ENTRY_COUNT}).`,
            );
          }

          // Strict UTF-8 filename decoding (rejects invalid byte sequences)
          const rawNameBuf = entry.fileName as unknown as Buffer;
          let entryName: string;
          try {
            entryName = UTF8_FATAL_DECODER.decode(rawNameBuf);
          } catch {
            throw new ResumeFileValidationException(
              'INVALID_DOCX_ARCHIVE',
              'DOCX archive contains an entry with invalid UTF-8 filename encoding.',
            );
          }

          validateZipEntryPath(entryName);

          // Reject Unix symbolic-link entries (S_IFLNK = 0o120000)
          const unixMode = (entry.externalFileAttributes >>> 16) & 0o170000;
          if (unixMode === 0o120000) {
            throw new ResumeFileValidationException(
              'INVALID_DOCX_ARCHIVE',
              'DOCX archive must not contain symbolic-link entries.',
            );
          }

          if ((entry.generalPurposeBitFlag & 0x0001) !== 0) {
            throw new ResumeFileValidationException(
              'INVALID_DOCX_ARCHIVE',
              'Encrypted DOCX archives are not supported.',
            );
          }

          if (
            entry.compressionMethod !== 0 &&
            entry.compressionMethod !== 8
          ) {
            throw new ResumeFileValidationException(
              'INVALID_DOCX_ARCHIVE',
              'Unsupported compression method inside DOCX archive.',
            );
          }

          if (
            entry.compressedSize >= 0xffffffff ||
            entry.uncompressedSize >= 0xffffffff
          ) {
            throw new ResumeFileValidationException(
              'INVALID_DOCX_ARCHIVE',
              'ZIP64 DOCX entries are not supported.',
            );
          }

          const normalizedName = entryName.toLowerCase();
          if (seenNormalizedNames.has(normalizedName)) {
            throw new ResumeFileValidationException(
              'INVALID_DOCX_ARCHIVE',
              'DOCX archive contains duplicate entries.',
            );
          }
          seenNormalizedNames.add(normalizedName);

          if (
            normalizedName.endsWith('vbaproject.bin') ||
            normalizedName.includes('word/vbadata.xml')
          ) {
            throw new ResumeFileValidationException(
              'INVALID_DOCX_ARCHIVE',
              'Macro-enabled Word documents are not permitted.',
            );
          }

          // Supplementary local-header consistency & byte-range capture
          const range = verifyLocalHeaderAndComputeRange(
            buffer,
            entry,
            rawNameBuf,
            cdOffset,
          );
          entryRanges.push(range);

          // Early declared-size rejection
          if (entry.uncompressedSize > MAX_DOCX_ENTRY_UNCOMPRESSED_BYTES) {
            throw new ResumeFileValidationException(
              'DOCX_SECURITY_LIMIT_EXCEEDED',
              'DOCX entry exceeds per-entry uncompressed size limit.',
            );
          }
          totalDeclaredUncompressed += entry.uncompressedSize;
          if (totalDeclaredUncompressed > MAX_DOCX_TOTAL_UNCOMPRESSED_BYTES) {
            throw new ResumeFileValidationException(
              'DOCX_SECURITY_LIMIT_EXCEEDED',
              'DOCX archive exceeds total uncompressed size limit.',
            );
          }

          // Directory entries have zero payload; verify all file entries via bounded streaming decompression
          if (!entryName.endsWith('/')) {
            const shouldBufferXml = REQUIRED_DOCX_XML_PARTS.has(normalizedName);
            const result = await streamAndVerifyEntry(
              zipfile,
              entry,
              shouldBufferXml,
              totalActualUncompressed,
            );
            totalActualUncompressed += result.actualBytes;
            if (shouldBufferXml && result.xmlBuffer) {
              xmlBuffers.set(normalizedName, result.xmlBuffer);
            }
          }

          zipfile.readEntry();
        })().catch(fail);
      });

      zipfile.readEntry();
    });

    assertNoOverlappingEntryRanges(entryRanges);
    validateOoxmlSemanticStructure(xmlBuffers);
  } finally {
    try {
      zipfile.close();
    } catch {
      // Ignore already-closed reader
    }
  }
}

/**
 * Validates candidate resume files (PDF and DOCX) using actual byte content,
 * maintained ZIP/XML parsing (`yauzl` + `fast-xml-parser`), native `node:zlib.crc32`,
 * namespace-aware OOXML structural verification, archive safety thresholds, and filename sanitization.
 * Note: This is format/structure validation only — NOT antivirus scanning (Stage 4F).
 */
@Injectable()
export class ResumeFileValidator {
  public async validate(
    input: ResumeFileValidationInput,
  ): Promise<ValidatedResumeFile> {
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

    // Read-only Buffer view over input bytes (never mutates input.content)
    const buffer = Buffer.from(
      input.content.buffer,
      input.content.byteOffset,
      input.content.byteLength,
    );

    if (extension === 'pdf') {
      validatePdfSignature(buffer);
    } else {
      await validateDocxArchive(buffer);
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
