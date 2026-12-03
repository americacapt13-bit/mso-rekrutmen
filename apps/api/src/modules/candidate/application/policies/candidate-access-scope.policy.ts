import { ActorContext } from '../../../../application/ports';

export type CandidateAccessScope = 'ALL' | 'ASSIGNED_RECRUITER' | 'DENIED';

/**
 * Resolves the approved candidate resource scope from the actor's active roles.
 * - `hr-manager`: operational access across all candidates (`ALL`).
 * - `recruiter` (without `hr-manager`): scoped to candidates with an application
 *   assigned to `actor.userId` (`ASSIGNED_RECRUITER`).
 * - `interviewer`: denied until Stage 4D introduces an explicit interviewer assignment model
 *   (never infers assignment from `scheduledById` or `interview_feedback`).
 * - `super-admin` and other roles without operational scope: denied (no implicit PII/scope bypass).
 * - Multi-role actors receive the union of their qualifying operational scopes.
 */
export function resolveCandidateAccessScope(
  actor: ActorContext,
): CandidateAccessScope {
  const roles = new Set(
    actor.activeRoles.map((role) => role.trim().toLowerCase()),
  );

  if (roles.has('hr-manager')) {
    return 'ALL';
  }

  if (roles.has('recruiter')) {
    return 'ASSIGNED_RECRUITER';
  }

  return 'DENIED';
}
