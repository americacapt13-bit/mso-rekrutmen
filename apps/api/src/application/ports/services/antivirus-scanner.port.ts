export type AntivirusScanStatusResult = 'CLEAN' | 'INFECTED' | 'SCANNER_ERROR';

export interface AntivirusScanOutcome {
  readonly status: AntivirusScanStatusResult;
  readonly threatName?: string;
  readonly failureCode?: string;
}

/**
 * Antivirus scanning port (implemented by local ClamAV clamd adapter).
 * Scanner unavailable/error MUST return 'SCANNER_ERROR' and NEVER 'CLEAN'.
 */
export interface IAntivirusScannerPort {
  scanFile(storageKey: string): Promise<AntivirusScanOutcome>;
}
