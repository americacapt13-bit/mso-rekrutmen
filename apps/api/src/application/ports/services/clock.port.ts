/**
 * Deterministic time abstraction port for Application Layer use cases and testability.
 */
export interface IClockPort {
  now(): Date;
}
