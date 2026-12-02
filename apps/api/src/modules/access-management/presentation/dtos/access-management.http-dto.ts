import { z } from 'zod';

const ROLE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CANONICAL_PERMISSION_PATTERN = /^[a-z0-9_-]+\.[a-z0-9_-]+$/;
const PERMISSION_RESOURCE_PATTERN = /^[a-z0-9_-]+$/;

export const RoleIdParamSchema = z.string().uuid('Invalid roleId UUID');
export const UserIdParamSchema = z.string().uuid('Invalid userId UUID');

export const RoleSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, 'Role slug is required')
  .max(50, 'Role slug must not exceed 50 characters')
  .regex(
    ROLE_SLUG_PATTERN,
    'Role slug must be lowercase alphanumeric with hyphens',
  );

export const CanonicalPermissionKeySchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, 'Permission key is required')
  .max(100, 'Permission key must not exceed 100 characters')
  .regex(
    CANONICAL_PERMISSION_PATTERN,
    'Permission key must match canonical format "resource.action"',
  );

/**
 * Explicitly parses query-string boolean literals ('true' | 'false').
 * Avoids z.coerce.boolean() which coerces non-empty string "false" to true.
 */
export const QueryBooleanSchema = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true');

const NullableDescriptionSchema = z
  .string()
  .trim()
  .max(255, 'Role description must not exceed 255 characters')
  .nullable()
  .optional()
  .transform((value) => (value && value.length > 0 ? value : null));

export const ListPermissionsQuerySchema = z
  .object({
    resource: z
      .string()
      .trim()
      .toLowerCase()
      .min(1, 'Resource filter must not be empty')
      .max(50, 'Resource filter must not exceed 50 characters')
      .regex(
        PERMISSION_RESOURCE_PATTERN,
        'Resource filter must contain only lowercase alphanumeric characters, underscores, or hyphens',
      )
      .optional(),
  })
  .strict();

export type ListPermissionsQueryDto = z.infer<
  typeof ListPermissionsQuerySchema
>;

export const ListRolesQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    includeInactive: QueryBooleanSchema.optional().default(false),
    isSystem: QueryBooleanSchema.optional(),
    search: z.string().trim().max(100).optional(),
  })
  .strict();

export type ListRolesQueryDto = z.infer<typeof ListRolesQuerySchema>;

export const CreateCustomRoleRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Role name is required')
      .max(100, 'Role name must not exceed 100 characters'),
    slug: RoleSlugSchema,
    description: NullableDescriptionSchema,
    permissionKeys: z
      .array(CanonicalPermissionKeySchema)
      .max(200, 'Too many permission keys'),
  })
  .strict();

export type CreateCustomRoleRequestDto = z.infer<
  typeof CreateCustomRoleRequestSchema
>;

export const UpdateCustomRoleRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Role name is required')
      .max(100, 'Role name must not exceed 100 characters'),
    description: NullableDescriptionSchema,
  })
  .strict();

export type UpdateCustomRoleRequestDto = z.infer<
  typeof UpdateCustomRoleRequestSchema
>;

const DeactivateCustomRoleBodySchema = z
  .object({
    reason: z
      .string()
      .trim()
      .max(500, 'Deactivation reason must not exceed 500 characters')
      .nullable()
      .optional()
      .transform((value) => (value && value.length > 0 ? value : null)),
  })
  .strict();

export const DeactivateCustomRoleRequestSchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  DeactivateCustomRoleBodySchema,
);

export type DeactivateCustomRoleRequestDto = z.infer<
  typeof DeactivateCustomRoleRequestSchema
>;

export const UpdateRolePermissionsRequestSchema = z
  .object({
    permissionKeys: z
      .array(CanonicalPermissionKeySchema)
      .max(200, 'Too many permission keys'),
  })
  .strict();

export type UpdateRolePermissionsRequestDto = z.infer<
  typeof UpdateRolePermissionsRequestSchema
>;

export const GetUserRolesQuerySchema = z
  .object({
    includeInactive: QueryBooleanSchema.optional(),
  })
  .strict();

export type GetUserRolesQueryDto = z.infer<typeof GetUserRolesQuerySchema>;

export const AssignUserRolesRequestSchema = z
  .object({
    roleSlugs: z.array(RoleSlugSchema).max(50, 'Too many role slugs'),
  })
  .strict();

export type AssignUserRolesRequestDto = z.infer<
  typeof AssignUserRolesRequestSchema
>;
