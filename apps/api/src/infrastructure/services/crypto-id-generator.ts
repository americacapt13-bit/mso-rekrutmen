import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { IIdGenerator } from '../../application/ports';

@Injectable()
export class CryptoIdGenerator implements IIdGenerator {
  public generateUuid(): string {
    return randomUUID();
  }
}
