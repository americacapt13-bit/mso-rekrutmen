import { z } from 'zod';

export const HealthStatusSchema = z.enum(['ok', 'degraded', 'error']);
export type HealthStatus = z.infer<typeof HealthStatusSchema>;

export const DatabaseStatusSchema = z.enum(['connected', 'disconnected', 'disabled']);
export type DatabaseStatus = z.infer<typeof DatabaseStatusSchema>;

export const HealthCheckResponseSchema = z.object({
  status: HealthStatusSchema,
  service: z.string(),
  version: z.string(),
  timestamp: z.string(),
  uptime: z.number(),
  database: DatabaseStatusSchema.optional(),
});

export type HealthCheckResponseDto = z.infer<typeof HealthCheckResponseSchema>;
