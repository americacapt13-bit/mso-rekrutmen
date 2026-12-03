const MAX_CANONICAL_DEPTH = 32;

function compareUtf16CodeUnits(a: string, b: string): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const diff = a.charCodeAt(i) - b.charCodeAt(i);
    if (diff !== 0) {
      return diff;
    }
  }
  return a.length - b.length;
}

function assertNoLoneSurrogates(str: string): void {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= str.length) {
        throw new Error('Canonical JSON string contains a lone high surrogate.');
      }
      const next = str.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) {
        throw new Error('Canonical JSON string contains an unpaired high surrogate.');
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new Error('Canonical JSON string contains a lone low surrogate.');
    }
  }
}

function serializeValue(
  value: unknown,
  seen: Set<object>,
  depth: number,
): string {
  if (depth > MAX_CANONICAL_DEPTH) {
    throw new Error('Canonical JSON input exceeds maximum nesting depth.');
  }

  if (value === null) {
    return 'null';
  }

  const t = typeof value;
  if (t === 'boolean') {
    return value ? 'true' : 'false';
  }

  if (t === 'number') {
    if (!Number.isFinite(value as number)) {
      throw new Error('Canonical JSON does not permit NaN or Infinity.');
    }
    if (Object.is(value, -0)) {
      return '0';
    }
    return JSON.stringify(value);
  }

  if (t === 'string') {
    assertNoLoneSurrogates(value as string);
    return JSON.stringify(value);
  }

  if (
    t === 'undefined' ||
    t === 'bigint' ||
    t === 'function' ||
    t === 'symbol'
  ) {
    throw new Error(`Canonical JSON does not support value type "${t}".`);
  }

  if (typeof value === 'object') {
    if (seen.has(value)) {
      throw new Error('Canonical JSON does not support circular references.');
    }
    seen.add(value);

    if (Array.isArray(value)) {
      const serializedItems = value.map((item) =>
        serializeValue(item, seen, depth + 1),
      );
      seen.delete(value);
      return `[${serializedItems.join(',')}]`;
    }

    const proto = Object.getPrototypeOf(value) as unknown;
    if (proto !== Object.prototype && proto !== null) {
      throw new Error(
        'Canonical JSON requires plain objects, arrays, and JSON primitives.',
      );
    }

    const record = value as Record<string, unknown>;
    const sortedKeys = Object.keys(record).sort(compareUtf16CodeUnits);
    const pairs: string[] = [];

    for (const key of sortedKeys) {
      assertNoLoneSurrogates(key);
      const entryValue = record[key];
      if (entryValue === undefined) {
        throw new Error(
          'Canonical JSON object properties must not have undefined values.',
        );
      }
      pairs.push(
        `${JSON.stringify(key)}:${serializeValue(entryValue, seen, depth + 1)}`,
      );
    }

    seen.delete(value);
    return `{${pairs.join(',')}}`;
  }

  throw new Error('Unsupported value in canonical JSON input.');
}

/**
 * RFC 8785 JSON Canonicalization Scheme (JCS) serializer:
 * - Zero insignificant whitespace.
 * - Object keys sorted by UTF-16 code units.
 * - IEEE 754 finite numbers formatted per ES6 Number::toString (-0 -> 0).
 * - Rejects non-finite numbers, undefined, BigInt, functions, symbols, circular refs, and lone surrogates.
 * - Preserves string contents verbatim (no business-data trimming inside JCS).
 */
export function canonicalizeRfc8785(value: unknown): string {
  return serializeValue(value, new Set<object>(), 0);
}
