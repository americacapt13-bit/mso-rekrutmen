import { z } from 'zod';
import { USER_STATUS } from '../../domain';

const USER_STATUS_VALUES = [
  USER_STATUS.ACTIVE,
  USER_STATUS.PENDING_VERIFICATION,
  USER_STATUS.SUSPENDED,
  USER_STATUS.DEACTIVATED,
] as const;

const CREATABLE_USER_STATUS_VALUES = [
  USER_STATUS.ACTIVE,
  USER_STATUS.PENDING_VERIFICATION,
] as const;

/**
 * Password schema matching Stage 3C.4-A / 3C.4-B security policy:
 * - 12 to 128 characters
 * - Must contain uppercase, lowercase, digit, and symbol
 * - NEVER trimmed (preserves intentional spaces per NIST SP 800-63B)
 */
const InitialPasswordSchema = z
  .string()
  .min(12, 'Initial password must be at least 12 characters')
  .max(128, 'Initial password must not exceed 128 characters')
  .refine((pwd) => /[A-Z]/.test(pwd), {
    message: 'Initial password must contain at least one uppercase letter',
  })
  .refine((pwd) => /[a-z]/.test(pwd), {
    message: 'Initial password must contain at least one lowercase letter',
  })
  .refine((pwd) => /[0-9]/.test(pwd), {
    message: 'Initial password must contain at least one digit',
  })
  .refine((pwd) => /[^A-Za-z0-9]/.test(pwd), {
    message: 'Initial password must contain at least one symbol',
  });

const OptionalReasonBodySchema = z
  .object({
    reason: z
      .string()
      .trim()
      .max(500, 'Reason must not exceed 500 characters')
      .nullable()
      .optional()
      .transform((value) => (value && value.length > 0 ? value : null)),
  })
  .strict();

export const ListUsersQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    status: z.enum(USER_STATUS_VALUES).optional(),
    search: z.string().trim().max(100).optional(),
  })
  .strict();

export type ListUsersQueryDto = z.infer<typeof ListUsersQuerySchema>;

export const CreateUserRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'User name is required')
      .max(255, 'User name must not exceed 255 characters'),
    email: z
      .string()
      .trim()
      .min(1, 'Email is required')
      .max(255, 'Email must not exceed 255 characters'),
    initialPassword: InitialPasswordSchema,
    status: z.enum(CREATABLE_USER_STATUS_VALUES).optional(),
  })
  .strict();

export type CreateUserRequestDto = z.infer<typeof CreateUserRequestSchema>;

export const UpdateUserRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'User name is required')
      .max(255, 'User name must not exceed 255 characters'),
    email: z
      .string()
      .trim()
      .min(1, 'Email is required')
      .max(255, 'Email must not exceed 255 characters'),
  })
  .strict();

export type UpdateUserRequestDto = z.infer<typeof UpdateUserRequestSchema>;

export const ActivateUserRequestSchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  OptionalReasonBodySchema,
);

export type ActivateUserRequestDto = z.infer<typeof ActivateUserRequestSchema>;

export const SuspendUserRequestSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(1, 'Suspension reason is required')
      .max(500, 'Suspension reason must not exceed 500 characters'),
  })
  .strict();

export type SuspendUserRequestDto = z.infer<typeof SuspendUserRequestSchema>;

export const DeactivateUserRequestSchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  OptionalReasonBodySchema,
);

export type DeactivateUserRequestDto = z.infer<
  typeof DeactivateUserRequestSchema
>;
