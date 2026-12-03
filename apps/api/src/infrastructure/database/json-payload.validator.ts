import { Prisma } from '@prisma/client';

function validateJsonValue(value: unknown, seen: Set<object>, depth: number): void {
  if (depth > 32) {
    throw new Error('JSON payload exceeds maximum nesting depth.');
  }

  if (value === null) {
    return;
  }

  const valueType = typeof value;
  if (valueType === 'string' || valueType === 'boolean') {
    return;
  }

  if (valueType === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('JSON payload contains a non-finite number (NaN or Infinity).');
    }
    return;
  }

  if (
    valueType === 'undefined' ||
    valueType === 'bigint' ||
    valueType === 'function' ||
    valueType === 'symbol'
  ) {
    throw new Error(`JSON payload contains unsupported value type "${valueType}".`);
  }

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new Error('JSON payload contains an invalid Date value.');
    }
    return;
  }

  if (typeof value === 'object') {
    if (seen.has(value)) {
      throw new Error('JSON payload contains a circular reference.');
    }
    seen.add(value);

    if (Array.isArray(value)) {
      for (const item of value) {
        validateJsonValue(item, seen, depth + 1);
      }
      seen.delete(value);
      return;
    }

    const proto = Object.getPrototypeOf(value) as unknown;
    if (proto !== Object.prototype && proto !== null) {
      throw new Error('JSON payload must contain only plain JSON objects and arrays.');
    }

    for (const entryValue of Object.values(value as Record<string, unknown>)) {
      if (entryValue === undefined) {
        throw new Error('JSON payload object contains an undefined property value.');
      }
      validateJsonValue(entryValue, seen, depth + 1);
    }

    seen.delete(value);
  }
}

/**
 * Runtime guard ensuring an unknown value is a strictly JSON-serializable plain object
 * before persistence to a PostgreSQL JSONB column via Prisma.
 * Throws generic validation errors without disclosing payload contents.
 */
export function assertValidJsonObject(
  value: unknown,
  fieldLabel: string,
): Prisma.InputJsonObject {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value instanceof Date
  ) {
    throw new Error(`${fieldLabel} must be a non-null plain JSON object.`);
  }

  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) {
    throw new Error(`${fieldLabel} must be a plain JSON object.`);
  }

  validateJsonValue(value, new Set<object>(), 0);
  return value as Prisma.InputJsonObject;
}
