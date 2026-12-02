import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  ApplicationNumber,
  ApplicationStageHistory,
  JobApplication,
  ApplicationReapplicationPolicy,
  ApplicationStageTransitionPolicy,
  ApplicationAlreadyActiveException,
  ApplicationCannotBeReappliedException,
  ApplicationTerminalStatusException,
  InvalidApplicationStageTransitionException,
  StageTransitionUnauthorizedException,
  InvalidApplicationNumberException,
} from '../../src/modules/application/domain';

describe('Application Domain Layer', () => {
  describe('ApplicationNumber Value Object', () => {
    it('should create valid application number matching APP-YYYYMMDD-XXXXX', () => {
      const appNum = ApplicationNumber.create('APP-20261111-00001');
      assert.strictEqual(appNum.getValue(), 'APP-20261111-00001');
    });

    it('should construct application number from date and 5-char alphanumeric suffix', () => {
      const date = new Date(Date.UTC(2026, 10, 11)); // Nov 11, 2026
      const appNum = ApplicationNumber.fromParts(date, 'K9X2B');
      assert.strictEqual(appNum.getValue(), 'APP-20261111-K9X2B');
    });

    it('should reject invalid formats', () => {
      assert.throws(() => ApplicationNumber.create('INVALID-123'), InvalidApplicationNumberException);
      assert.throws(() => ApplicationNumber.create('APP-2026-00001'), InvalidApplicationNumberException);
      assert.throws(() => ApplicationNumber.create('APP-20261111-1'), InvalidApplicationNumberException);
    });
  });

  describe('ApplicationReapplicationPolicy', () => {
    const candidateId = 'cand-1';
    const vacancyId = 'vac-1';

    it('should allow initial application when no prior applications exist', () => {
      assert.strictEqual(ApplicationReapplicationPolicy.canReapply(candidateId, vacancyId, []).allowed, true);
      assert.doesNotThrow(() => ApplicationReapplicationPolicy.assertCanReapply(candidateId, vacancyId, []));
    });

    it('should ALLOW re-application when the previous application was REJECTED', () => {
      const history = [
        {
          id: 'app-old',
          candidateId,
          vacancyId,
          status: 'REJECTED' as const,
          createdAt: new Date('2026-10-01'),
        },
      ];

      assert.strictEqual(ApplicationReapplicationPolicy.canReapply(candidateId, vacancyId, history).allowed, true);
      assert.doesNotThrow(() => ApplicationReapplicationPolicy.assertCanReapply(candidateId, vacancyId, history));
    });

    it('should BLOCK re-application when there is an ACTIVE application (e.g. SUBMITTED, SCREENING, INTERVIEW, OFFER)', () => {
      const activeStages = ['SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER'] as const;

      for (const stage of activeStages) {
        const history = [
          {
            id: 'app-active',
            candidateId,
            vacancyId,
            status: stage,
            createdAt: new Date('2026-11-01'),
          },
        ];

        const check = ApplicationReapplicationPolicy.canReapply(candidateId, vacancyId, history);
        assert.strictEqual(check.allowed, false);
        assert.throws(
          () => ApplicationReapplicationPolicy.assertCanReapply(candidateId, vacancyId, history),
          ApplicationAlreadyActiveException,
        );
      }
    });

    it('should BLOCK re-application when the latest application was WITHDRAWN', () => {
      const history = [
        {
          id: 'app-withdrawn',
          candidateId,
          vacancyId,
          status: 'WITHDRAWN' as const,
          createdAt: new Date('2026-10-15'),
        },
      ];

      const check = ApplicationReapplicationPolicy.canReapply(candidateId, vacancyId, history);
      assert.strictEqual(check.allowed, false);
      assert.throws(
        () => ApplicationReapplicationPolicy.assertCanReapply(candidateId, vacancyId, history),
        ApplicationCannotBeReappliedException,
      );
    });

    it('should BLOCK re-application when the latest application was HIRED', () => {
      const history = [
        {
          id: 'app-hired',
          candidateId,
          vacancyId,
          status: 'HIRED' as const,
          createdAt: new Date('2026-10-15'),
        },
      ];

      const check = ApplicationReapplicationPolicy.canReapply(candidateId, vacancyId, history);
      assert.strictEqual(check.allowed, false);
      assert.throws(
        () => ApplicationReapplicationPolicy.assertCanReapply(candidateId, vacancyId, history),
        ApplicationCannotBeReappliedException,
      );
    });
  });

  describe('ApplicationStageTransitionPolicy & Role Restrictions', () => {
    const superAdminActor = { id: 'sa-1', roleSlug: 'super-admin', isSuperAdmin: true };
    const hrManagerActor = { id: 'hr-1', roleSlug: 'hr-manager', isHRManager: true };
    const recruiterActor = { id: 'rec-1', roleSlug: 'recruiter', isRecruiter: true };
    const interviewerActor = { id: 'int-1', roleSlug: 'interviewer', isInterviewer: true };

    it('should allow valid linear pipeline transitions: SUBMITTED -> SCREENING -> SHORTLISTED -> INTERVIEW -> OFFER -> HIRED', () => {
      assert.doesNotThrow(() => ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'SUBMITTED', 'SCREENING', hrManagerActor));
      assert.doesNotThrow(() => ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'SCREENING', 'SHORTLISTED', hrManagerActor));
      assert.doesNotThrow(() => ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'SHORTLISTED', 'INTERVIEW', hrManagerActor));
      assert.doesNotThrow(() => ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'INTERVIEW', 'OFFER', hrManagerActor));
      assert.doesNotThrow(() => ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'OFFER', 'HIRED', hrManagerActor));
    });

    it('should allow transition to REJECTED and WITHDRAWN from any active stage', () => {
      const activeStages = ['SUBMITTED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFER'] as const;
      for (const st of activeStages) {
        assert.doesNotThrow(() => ApplicationStageTransitionPolicy.assertValidTransition('app-1', st, 'REJECTED', hrManagerActor));
        assert.doesNotThrow(() => ApplicationStageTransitionPolicy.assertValidTransition('app-1', st, 'WITHDRAWN', hrManagerActor));
      }
    });

    it('should reject invalid pipeline leaps (e.g. SUBMITTED directly to OFFER, or SCREENING to HIRED)', () => {
      assert.throws(
        () => ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'SUBMITTED', 'OFFER', hrManagerActor),
        InvalidApplicationStageTransitionException,
      );
      assert.throws(
        () => ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'SCREENING', 'HIRED', hrManagerActor),
        InvalidApplicationStageTransitionException,
      );
    });

    it('should strictly PREVENT any transition from terminal states (REJECTED, WITHDRAWN, HIRED)', () => {
      assert.throws(
        () => ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'REJECTED', 'SCREENING', superAdminActor),
        ApplicationTerminalStatusException,
      );
      assert.throws(
        () => ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'WITHDRAWN', 'SUBMITTED', superAdminActor),
        ApplicationTerminalStatusException,
      );
      assert.throws(
        () => ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'HIRED', 'OFFER', superAdminActor),
        ApplicationTerminalStatusException,
      );
    });

    it('should CAP Recruiter authority at INTERVIEW (forbidden from OFFER and HIRED)', () => {
      // Recruiter CAN advance up to INTERVIEW
      assert.doesNotThrow(() =>
        ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'SUBMITTED', 'SCREENING', recruiterActor),
      );
      assert.doesNotThrow(() =>
        ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'SHORTLISTED', 'INTERVIEW', recruiterActor),
      );

      // Recruiter CANNOT advance to OFFER or HIRED
      assert.throws(
        () => ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'INTERVIEW', 'OFFER', recruiterActor),
        StageTransitionUnauthorizedException,
      );
      assert.throws(
        () => ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'OFFER', 'HIRED', recruiterActor),
        StageTransitionUnauthorizedException,
      );
    });

    it('should STRICTLY FORBID Interviewer from modifying application stages', () => {
      assert.throws(
        () => ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'SUBMITTED', 'SCREENING', interviewerActor),
        StageTransitionUnauthorizedException,
      );
      assert.throws(
        () => ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'SHORTLISTED', 'INTERVIEW', interviewerActor),
        StageTransitionUnauthorizedException,
      );
      assert.throws(
        () => ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'INTERVIEW', 'REJECTED', interviewerActor),
        StageTransitionUnauthorizedException,
      );
    });

    it('should grant HR Manager EXCLUSIVE authority for OFFER and HIRED decisions', () => {
      assert.doesNotThrow(() =>
        ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'INTERVIEW', 'OFFER', hrManagerActor),
      );
      assert.doesNotThrow(() =>
        ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'OFFER', 'HIRED', hrManagerActor),
      );
    });

    it('should strictly FORBID Super Admin from operational OFFER and HIRED transitions (Strict Separation of Duties)', () => {
      // Super Admin is blocked from operational hiring decisions
      assert.throws(
        () => ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'INTERVIEW', 'OFFER', superAdminActor),
        StageTransitionUnauthorizedException,
      );
      assert.throws(
        () => ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'OFFER', 'HIRED', superAdminActor),
        StageTransitionUnauthorizedException,
      );

      // Super Admin CAN perform non-OFFER/HIRED transitions (e.g. SUBMITTED -> SCREENING)
      assert.doesNotThrow(() =>
        ApplicationStageTransitionPolicy.assertValidTransition('app-1', 'SUBMITTED', 'SCREENING', superAdminActor),
      );
    });
  });

  describe('JobApplication Entity & Stage History Immutability', () => {
    it('should create initial application with initial stage history record', () => {
      const app = JobApplication.createInitial({
        id: 'app-100',
        applicationNumber: ApplicationNumber.create('APP-20261111-00100'),
        candidateId: 'cand-1',
        vacancyId: 'vac-1',
        initialHistoryId: 'hist-1',
        actorId: 'cand-1',
      });

      assert.strictEqual(app.status, 'SUBMITTED');
      assert.strictEqual(app.stageHistories.length, 1);
      assert.strictEqual(app.stageHistories[0].toStatus, 'SUBMITTED');
      assert.strictEqual(app.stageHistories[0].fromStatus, null);
    });

    it('should append immutable stage history records upon valid transition', () => {
      const app = JobApplication.createInitial({
        id: 'app-100',
        applicationNumber: ApplicationNumber.create('APP-20261111-00100'),
        candidateId: 'cand-1',
        vacancyId: 'vac-1',
        initialHistoryId: 'hist-1',
        actorId: 'cand-1',
      });

      const recruiterActor = { id: 'rec-1', roleSlug: 'recruiter', isRecruiter: true };
      app.transitionStage({
        toStatus: 'SCREENING',
        historyId: 'hist-2',
        actor: recruiterActor,
        reason: 'Resume screening passed',
      });

      assert.strictEqual(app.status, 'SCREENING');
      assert.strictEqual(app.stageHistories.length, 2);

      const latestHistory = app.stageHistories[1];
      assert.strictEqual(latestHistory.fromStatus, 'SUBMITTED');
      assert.strictEqual(latestHistory.toStatus, 'SCREENING');
      assert.strictEqual(latestHistory.changedById, 'rec-1');
      assert.strictEqual(latestHistory.reason, 'Resume screening passed');
    });
  });
});
