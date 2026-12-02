import { ApplicationNumber } from '../../../modules/application/domain';

/**
 * Cryptographically secure generator port for canonical application numbers (APP-YYYYMMDD-XXXXX).
 * Suffix consists of 5 random uppercase alphanumeric characters (A-Z, 0-9).
 */
export interface IApplicationNumberGenerator {
  generate(date: Date): ApplicationNumber;
}
