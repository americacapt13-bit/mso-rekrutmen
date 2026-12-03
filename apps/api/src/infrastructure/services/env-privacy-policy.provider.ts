import { Injectable } from '@nestjs/common';
import { IPrivacyPolicyProvider } from '../../modules/application/application';

/**
 * Fail-closed environment-backed provider for the currently active privacy policy version.
 * Returns `null` when `PRIVACY_POLICY_VERSION` is unset or blank so new public submissions
 * remain blocked until the Product Owner approves and configures a production policy version.
 */
@Injectable()
export class EnvPrivacyPolicyProvider implements IPrivacyPolicyProvider {
  private env: NodeJS.ProcessEnv = process.env;

  public static withEnv(env: NodeJS.ProcessEnv): EnvPrivacyPolicyProvider {
    const provider = new EnvPrivacyPolicyProvider();
    provider.env = env;
    return provider;
  }

  public getActivePolicyVersion(): string | null {
    const raw = this.env.PRIVACY_POLICY_VERSION;
    if (typeof raw !== 'string') {
      return null;
    }
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
}
