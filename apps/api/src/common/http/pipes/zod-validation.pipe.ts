import { BadRequestException, PipeTransform } from '@nestjs/common';
import type { ZodError, ZodType } from 'zod';

/**
 * Formats Zod validation issues into a consistent field-level error map
 * compatible with ApiErrorResponse['errors'] without exposing stack traces
 * or internal schema metadata.
 */
export function formatZodIssues(error: ZodError): Record<string, string[]> {
  const grouped = new Map<string, string[]>();

  for (const issue of error.issues) {
    const fieldPath =
      issue.path.length > 0 ? issue.path.map(String).join('.') : '_root';
    const existing = grouped.get(fieldPath);
    if (existing) {
      existing.push(issue.message);
    } else {
      grouped.set(fieldPath, [issue.message]);
    }
  }

  const fieldErrors = Object.create(null) as Record<string, string[]>;
  for (const [key, messages] of grouped.entries()) {
    Object.defineProperty(fieldErrors, key, {
      value: messages,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  return fieldErrors;
}

/**
 * Custom NestJS validation pipe powered by Zod.
 * - Parses and returns transformed/coerced output according to the provided schema.
 * - Throws HTTP 400 BadRequestException with structured `VALIDATION_ERROR` payload on failure.
 * - Never exposes stack traces or internal runtime details.
 */
export class ZodValidationPipe<TOutput = unknown>
  implements PipeTransform<unknown, TOutput>
{
  constructor(private readonly schema: ZodType<TOutput>) {}

  public transform(value: unknown): TOutput {
    const result = this.schema.safeParse(value);

    if (result.success) {
      return result.data;
    }

    const errors = formatZodIssues(result.error);
    throw new BadRequestException({
      code: 'VALIDATION_ERROR',
      message: 'Request validation failed.',
      errors,
    });
  }
}
