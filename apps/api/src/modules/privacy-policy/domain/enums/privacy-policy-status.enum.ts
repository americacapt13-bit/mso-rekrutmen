export const PRIVACY_POLICY_STATUSES = [
  'DRAFT',
  'ACTIVE',
  'ARCHIVED',
] as const;

export enum PrivacyPolicyStatus {
  DRAFT = 'DRAFT',
  ACTIVE = 'ACTIVE',
  ARCHIVED = 'ARCHIVED',
}

export function isValidPrivacyPolicyStatus(
  value: unknown,
): value is PrivacyPolicyStatus {
  return (
    typeof value === 'string' &&
    (PRIVACY_POLICY_STATUSES as readonly string[]).includes(value)
  );
}
