import { DomainException } from '../../../../common/domain';

export class InvalidPrivacyPolicyVersionException extends DomainException {
  constructor(message: string) {
    super(message, 'INVALID_PRIVACY_POLICY_VERSION');
  }
}

export class InvalidPrivacyPolicyInputException extends DomainException {
  constructor(message: string) {
    super(message, 'INVALID_PRIVACY_POLICY_INPUT');
  }
}

export class InvalidPrivacyPolicyContentException extends DomainException {
  constructor(message: string) {
    super(message, 'INVALID_PRIVACY_POLICY_CONTENT');
  }
}

export class InvalidPrivacyPolicyTransitionException extends DomainException {
  constructor(message: string) {
    super(message, 'INVALID_PRIVACY_POLICY_TRANSITION');
  }
}

export class PublishedPolicyImmutableException extends DomainException {
  constructor(message: string) {
    super(message, 'PUBLISHED_POLICY_IMMUTABLE');
  }
}

export class InvalidPrivacyPolicyRevisionException extends DomainException {
  constructor(message: string) {
    super(message, 'INVALID_PRIVACY_POLICY_REVISION');
  }
}

export class InvalidPrivacyPolicyTimestampException extends DomainException {
  constructor(message: string) {
    super(message, 'INVALID_PRIVACY_POLICY_TIMESTAMP');
  }
}
