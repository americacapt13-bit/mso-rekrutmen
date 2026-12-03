import { Injectable } from '@nestjs/common';
import {
  AdvisoryLockKeys,
  IPublicApplicationLockKeyDeriver,
} from '../../modules/application/application';
import { derivePublicApplicationAdvisoryLockKeys } from '../database';

@Injectable()
export class PublicApplicationLockKeyDeriver
  implements IPublicApplicationLockKeyDeriver
{
  public derive(normalizedEmail: string, vacancyId: string): AdvisoryLockKeys {
    return derivePublicApplicationAdvisoryLockKeys(normalizedEmail, vacancyId);
  }
}
