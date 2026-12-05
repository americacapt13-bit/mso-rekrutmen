export const PRIVACY_POLICY_CONTENT_FORMATS = ['MARKDOWN'] as const;

export enum PrivacyPolicyContentFormat {
  MARKDOWN = 'MARKDOWN',
}

export function isValidPrivacyPolicyContentFormat(
  value: unknown,
): value is PrivacyPolicyContentFormat {
  return (
    typeof value === 'string' &&
    (PRIVACY_POLICY_CONTENT_FORMATS as readonly string[]).includes(value)
  );
}
