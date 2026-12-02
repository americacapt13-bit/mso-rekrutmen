import type { Request } from 'express';
import type { ActorContext } from '../../../application/ports';

export type AuthSource = 'cookie' | 'bearer';

export interface RequestMetadataContext {
  readonly ipAddress: string | null;
  readonly userAgent: string | null;
}

/**
 * Express Request extended with trusted backend authentication context.
 * `actor` and `authSource` are populated exclusively by the authentication layer
 * and must never be trusted from unvalidated client input.
 */
export interface AuthenticatedRequest extends Request {
  actor?: ActorContext;
  authSource?: AuthSource;
  cookies: Record<string, string | undefined>;
}
