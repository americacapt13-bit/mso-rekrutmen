/**
 * Deterministic-friendly UUID generation port for Application Layer use cases.
 * Shared contract across Identity & Access (Stage 2.1) and Access Management (Stage 2.2).
 */
export interface IIdGenerator {
  generateUuid(): string;
}
