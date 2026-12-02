import { z } from 'zod';

const QueryBooleanSchema = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true');

export const DepartmentIdParamSchema = z.uuidv4(
  'Invalid departmentId UUID v4 format',
);

export const ListDepartmentsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    includeInactive: QueryBooleanSchema.optional().default(false),
    search: z.string().trim().max(100).optional(),
  })
  .strict();

export type ListDepartmentsQueryDto = z.infer<
  typeof ListDepartmentsQuerySchema
>;

export const CreateDepartmentRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Department name is required')
      .max(100, 'Department name must not exceed 100 characters'),
    code: z
      .string()
      .trim()
      .min(2, 'Department code must be at least 2 characters')
      .max(20, 'Department code must not exceed 20 characters'),
    description: z
      .string()
      .trim()
      .max(2000, 'Department description must not exceed 2000 characters')
      .nullable()
      .optional()
      .transform((value) => (value && value.length > 0 ? value : null)),
  })
  .strict();

export type CreateDepartmentRequestDto = z.infer<
  typeof CreateDepartmentRequestSchema
>;

export const UpdateDepartmentRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Department name is required')
      .max(100, 'Department name must not exceed 100 characters'),
    code: z
      .string()
      .trim()
      .min(2, 'Department code must be at least 2 characters')
      .max(20, 'Department code must not exceed 20 characters'),
    description: z
      .string()
      .trim()
      .max(2000, 'Department description must not exceed 2000 characters')
      .nullable()
      .optional()
      .transform((value) => {
        if (value === undefined) {
          return undefined;
        }
        if (value === null) {
          return null;
        }
        return value.length > 0 ? value : null;
      }),
  })
  .strict();

export type UpdateDepartmentRequestDto = z.infer<
  typeof UpdateDepartmentRequestSchema
>;

export const ActivateDepartmentRequestSchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  z.object({}).strict(),
);

export type ActivateDepartmentRequestDto = z.infer<
  typeof ActivateDepartmentRequestSchema
>;

export const DeactivateDepartmentRequestSchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  z
    .object({
      reason: z
        .string()
        .trim()
        .min(1, 'Reason must be at least 1 character when provided')
        .max(500, 'Reason must not exceed 500 characters')
        .optional(),
    })
    .strict(),
);

export type DeactivateDepartmentRequestDto = z.infer<
  typeof DeactivateDepartmentRequestSchema
>;
