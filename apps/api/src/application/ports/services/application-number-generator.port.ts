import { ApplicationNumber } from '../../../modules/application/domain';

/**
 * Cryptographically secure generator port for canonical application numbers (MSO-YYMMDD-XXXXX).
 * Date segment uses Asia/Jakarta (WIB, UTC+7); suffix consists of 5 random uppercase alphanumeric characters (A-Z, 0-9).
 */
export interface IApplicationNumberGenerator {
  generate(date: Date): ApplicationNumber;
}
