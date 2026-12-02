import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/**
 * Sets Cache-Control: no-store and Pragma: no-cache headers before NestJS global guards
 * and validation pipes run, ensuring every authentication response (success or failure)
 * is never cached by browsers or intermediate proxies.
 */
@Injectable()
export class AuthNoStoreMiddleware implements NestMiddleware {
  public use(_req: Request, res: Response, next: NextFunction): void {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    next();
  }
}
