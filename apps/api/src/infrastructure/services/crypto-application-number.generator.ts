import { Injectable } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { IApplicationNumberGenerator } from '../../application/ports';
import { ApplicationNumber } from '../../modules/application/domain';

export const APPLICATION_NUMBER_SUFFIX_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
export const APPLICATION_NUMBER_SUFFIX_LENGTH = 5;
export const MAX_APPLICATION_NUMBER_GENERATION_ATTEMPTS = 5;

export type RandomIntProvider = (min: number, max: number) => number;

/**
 * Cryptographically secure generator for canonical `MSO-YYMMDD-XXXXX` application numbers.
 * - Uses Node.js `crypto.randomInt` (unbiased CSPRNG, zero modulo bias, no `Math.random()`).
 * - Converts the supplied Date explicitly to `Asia/Jakarta` (WIB, UTC+7) via `ApplicationNumber.fromParts`.
 * - Pure generator with zero database lookups; transactional collision retry (max 5 attempts)
 *   belongs to Stage 4B.6 submission orchestration.
 */
@Injectable()
export class CryptoApplicationNumberGenerator
  implements IApplicationNumberGenerator
{
  private nextRandomInt: RandomIntProvider = randomInt;

  public static withRandomProvider(
    randomIntProvider: RandomIntProvider,
  ): CryptoApplicationNumberGenerator {
    const instance = new CryptoApplicationNumberGenerator();
    instance.nextRandomInt = randomIntProvider;
    return instance;
  }

  public generate(date: Date): ApplicationNumber {
    const alphabetLength = APPLICATION_NUMBER_SUFFIX_ALPHABET.length;
    let suffix = '';
    for (let i = 0; i < APPLICATION_NUMBER_SUFFIX_LENGTH; i += 1) {
      const idx = this.nextRandomInt(0, alphabetLength);
      suffix += APPLICATION_NUMBER_SUFFIX_ALPHABET[idx];
    }
    return ApplicationNumber.fromParts(date, suffix);
  }
}
