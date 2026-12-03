import { z } from 'zod';
import { EMPLOYMENT_TYPES } from '../../domain';

export const VacancyIdParamSchema = z.uuidv4();
const date = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const fields = {
  departmentId: z.uuidv4(),
  title: z.string().trim().min(1).max(255),
  slug: z.string().trim().min(3).max(100).optional(),
  description: z.string().trim().min(1),
  requirements: z.string().trim().min(1),
  employmentType: z.enum(EMPLOYMENT_TYPES),
  workLocation: z.string().trim().min(1).max(100),
  quota: z.number().int().positive().nullable().optional(),
  closingAt: date.nullable().optional(),
};

export const CreateVacancyRequestSchema = z
  .object({
    ...fields,
    employmentType: fields.employmentType.default('FULL_TIME'),
  })
  .strict();
export const UpdateVacancyRequestSchema = z
  .object(fields)
  .partial()
  .strict()
  .refine(
    (value) => Object.values(value).some((field) => field !== undefined),
    'At least one field is required'
  );
export const PublishVacancyRequestSchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  z.object({ publishedAt: date.optional() }).strict()
);
export const CloseVacancyRequestSchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  z.object({ reason: z.string().trim().min(1).max(500).optional() }).strict()
);
export const ArchiveVacancyRequestSchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  z.object({}).strict()
);
const filters = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  departmentId: z.uuidv4().optional(),
  employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
  search: z.string().trim().max(100).optional(),
};
export const ListPublicVacanciesQuerySchema = z.object(filters).strict();
export const ListInternalVacanciesQuerySchema = z
  .object({
    ...filters,
    status: z.enum(['DRAFT', 'PUBLISHED', 'CLOSED', 'ARCHIVED']).optional(),
  })
  .strict();
export type CreateVacancyRequestDto = z.infer<typeof CreateVacancyRequestSchema>;
export type UpdateVacancyRequestDto = z.infer<typeof UpdateVacancyRequestSchema>;
export type PublishVacancyRequestDto = z.infer<typeof PublishVacancyRequestSchema>;
export type CloseVacancyRequestDto = z.infer<typeof CloseVacancyRequestSchema>;
export type ArchiveVacancyRequestDto = z.infer<typeof ArchiveVacancyRequestSchema>;
export type ListPublicVacanciesQueryDto = z.infer<typeof ListPublicVacanciesQuerySchema>;
export type ListInternalVacanciesQueryDto = z.infer<typeof ListInternalVacanciesQuerySchema>;
