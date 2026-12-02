import { z } from 'zod';

/**
 * Login request schema per approved decision OQ-F3 Option A:
 * - Does NOT apply `.email()` so non-empty invalid email formats pass to LoginUseCase
 *   and return generic 401 INVALID_CREDENTIALS.
 * - Rejects empty email, empty password, wrong types, or unknown properties with 400 VALIDATION_ERROR.
 */
export const LoginRequestSchema = z
  .object({
    email: z.string().trim().min(1, 'Email is required').max(255),
    password: z.string().min(1, 'Password is required').max(1024),
  })
  .strict();

export type LoginRequestDto = z.infer<typeof LoginRequestSchema>;

export const UserIdParamSchema = z.string().uuid('Invalid userId UUID');

export const AdminRevokeUserSessionsRequestSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(1, 'Revocation reason is required')
      .max(500),
  })
  .strict();

export type AdminRevokeUserSessionsRequestDto = z.infer<
  typeof AdminRevokeUserSessionsRequestSchema
>;
