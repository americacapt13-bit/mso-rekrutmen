export interface StoreQuarantineFileInput {
  readonly content: Uint8Array;
  readonly extension: string;
}

export interface StoredFileMetadata {
  readonly storageKey: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

/**
 * Private filesystem storage port.
 * Uses runtime-agnostic Uint8Array instead of Node.js Buffer.
 */
export interface IFileStoragePort {
  saveToQuarantine(
    input: StoreQuarantineFileInput,
  ): Promise<StoredFileMetadata>;

  moveToClean(quarantineKey: string): Promise<string>;

  deleteFile(storageKey: string): Promise<void>;

  readCleanFile(storageKey: string): Promise<Uint8Array>;
}
