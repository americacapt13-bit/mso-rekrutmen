import { ApplicationException } from '../../../../application/ports';

export class PrivacyPolicyRevisionConflictException extends ApplicationException {
  constructor(
    message = 'Privacy policy draft has been modified concurrently (stale revision).',
  ) {
    super('PRIVACY_POLICY_REVISION_CONFLICT', message);
  }
}

export class StaleActivePrivacyPolicyException extends ApplicationException {
  constructor(
    message = 'Active privacy policy state changed concurrently; refresh and retry publication.',
  ) {
    super('STALE_ACTIVE_PRIVACY_POLICY', message);
  }
}
