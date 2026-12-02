import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/**
 * Sets Cache-Control: no-store and Pragma: no-cache headers before NestJS global guards
 * and validation pipes execute on internal Department/Vacancy routes, ensuring administrative
 * responses (success or error) are never cached by browsers or intermediate proxies.
 */
@Injectable()
export class VacancyNoStoreMiddleware implements NestMiddleware {
  public use(_req: Request, res: Response, next: NextFunction): void {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    next();
  }
}
