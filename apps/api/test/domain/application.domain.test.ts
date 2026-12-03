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
  InvalidApplicationSubmissionException,
  InvalidStageHistoryActorException,
} from '../../src/modules/application/domain';

describe('Application Domain Layer', () => {
  describe('ApplicationNumber Value Object', () => {
    it('should create valid canonical MSO-YYMMDD-XXXXX application numbers and preserve historical APP-YYYYMMDD-XXXXX rehydration', () => {
      const msoNum = ApplicationNumber.create('MSO-261203-A7K2P');
      assert.strictEqual(msoNum.getValue(), 'MSO-261203-A7K2P');
      assert.strictEqual(msoNum.getValue().length, 16);
      assert.strictEqual(msoNum.isCanonicalMsoFormat(), true);
      assert.strictEqual(msoNum.isLegacyFormat(), false);

      const legacyNum = ApplicationNumber.create('APP-20261111-00001');
      assert.strictEqual(legacyNum.getValue(), 'APP-20261111-00001');
      assert.strictEqual(legacyNum.isLegacyFormat(), true);
      assert.strictEqual(legacyNum.isCanonicalMsoFormat(), false);
    });

    it('should construct canonical MSO-YYMMDD-XXXXX from timestamp using Asia/Jakarta (WIB, UTC+7) conversion', () => {
      assert.strictEqual(
        ApplicationNumber.fromParts(
          new Date('2026-12-03T16:59:59Z'),
          'K9X2B',
        ).getValue(),
        'MSO-261203-K9X2B',
      );
      assert.strictEqual(
        ApplicationNumber.fromParts(
          new Date('2026-12-03T17:00:00Z'),
          'K9X2B',
        ).getValue(),
        'MSO-261204-K9X2B',
      );
      assert.strictEqual(
        ApplicationNumber.fromParts(
          new Date('2026-12-31T17:00:00Z'),
          'A7K2P',
        ).getValue(),
        'MSO-270101-A7K2P',
      );
      assert.strictEqual(
        ApplicationNumber.fromParts(
          new Date('2028-02-28T17:00:00Z'),
          'LEAP1',
        ).getValue(),
        'MSO-280229-LEAP1',
      );
    });

    it('should reject invalid formats and impossible calendar dates', () => {
      assert.throws(() => ApplicationNumber.create('INVALID-123'), InvalidApplicationNumberException);
      assert.throws(() => ApplicationNumber.create('MSO-20261203-A7K2P'), InvalidApplicationNumberException);
      assert.throws(() => ApplicationNumber.create('MSO-261203-1'), InvalidApplicationNumberException);
      assert.throws(() => ApplicationNumber.create('MSO-260230-A7K2P'), InvalidApplicationNumberException);
      assert.throws(() => ApplicationNumber.create('MSO-261301-A7K2P'), InvalidApplicationNumberException);
      assert.throws(() => ApplicationNumber.create('APP-2026-00001'), InvalidApplicationNumberException);
      assert.throws(() => ApplicationNumber.fromParts(new Date('invalid'), 'A7K2P'), InvalidApplicationNumberException);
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

    it('should order latest applications deterministically by appliedAt DESC, createdAt DESC, id DESC', () => {
      const t1 = new Date('2026-10-15T10:00:00.000Z');
      const t2 = new Date('2026-10-16T10:00:00.000Z');

      // Same createdAt, but appliedAt differs -> later appliedAt (REJECTED) wins over earlier WITHDRAWN
      const byAppliedAt = [
        {
          id: 'app-z',
          candidateId,
          vacancyId,
          status: 'WITHDRAWN' as const,
          appliedAt: t1,
          createdAt: t2,
        },
        {
          id: 'app-a',
          candidateId,
          vacancyId,
          status: 'REJECTED' as const,
          appliedAt: t2,
          createdAt: t1,
        },
      ];
      assert.strictEqual(
        ApplicationReapplicationPolicy.canReapply(candidateId, vacancyId, byAppliedAt).allowed,
        true,
      );

      // Equal appliedAt and createdAt -> id DESC tie-breaker decides (app-2 WITHDRAWN > app-1 REJECTED)
      const byIdTieBreak = [
        {
          id: 'app-1',
          candidateId,
          vacancyId,
          status: 'REJECTED' as const,
          appliedAt: t1,
          createdAt: t1,
        },
        {
          id: 'app-2',
          candidateId,
          vacancyId,
          status: 'WITHDRAWN' as const,
          appliedAt: t1,
          createdAt: t1,
        },
      ];
      assert.strictEqual(
        ApplicationReapplicationPolicy.canReapply(candidateId, vacancyId, byIdTieBreak).allowed,
        false,
      );
      assert.throws(
        () => ApplicationReapplicationPolicy.assertCanReapply(candidateId, vacancyId, byIdTieBreak),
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

    it('should create public submission with complete metadata, appliedAt/submittedAt mapping, and null actor history', () => {
      const submittedAt = new Date('2026-12-03T04:00:00.000Z');
      const consentAt = new Date('2026-12-03T03:59:59.000Z');

      const app = JobApplication.createPublicSubmission({
        id: 'app-pub-1',
        applicationNumber: ApplicationNumber.create('APP-20261203-A1B2C'),
        candidateId: 'cand-pub-1',
        vacancyId: 'vac-pub-1',
        initialHistoryId: 'hist-pub-1',
        candidateNameSnapshot: '  Budi Santoso  ',
        candidatePhoneSnapshot: ' +6281234567890 ',
        coverLetter: '  Excited to join the engineering team.  ',
        privacyConsentAt: consentAt,
        privacyPolicyVersion: '  v1.0  ',
        submittedAt,
      });

      assert.strictEqual(app.status, 'SUBMITTED');
      assert.strictEqual(app.submittedAt, submittedAt);
      assert.strictEqual(app.appliedAt, submittedAt);
      assert.strictEqual(app.currentStageChangedAt, submittedAt);
      assert.strictEqual(app.candidateNameSnapshot, 'Budi Santoso');
      assert.strictEqual(app.candidatePhoneSnapshot, '+6281234567890');
      assert.strictEqual(app.coverLetter, 'Excited to join the engineering team.');
      assert.strictEqual(app.privacyConsentAt, consentAt);
      assert.strictEqual(app.privacyPolicyVersion, 'v1.0');
      assert.strictEqual(app.assignedRecruiterId, null);
      assert.strictEqual(app.rejectionReason, null);
      assert.strictEqual(app.withdrawnReason, null);
      assert.strictEqual(app.hasCompleteSubmissionMetadata(), true);

      assert.strictEqual(app.stageHistories.length, 1);
      assert.strictEqual(app.stageHistories[0].fromStatus, null);
      assert.strictEqual(app.stageHistories[0].toStatus, 'SUBMITTED');
      assert.strictEqual(app.stageHistories[0].changedById, null);
    });

    it('should reject public submission with missing or invalid submission metadata', () => {
      const base = {
        id: 'app-pub-bad',
        applicationNumber: ApplicationNumber.create('APP-20261203-Z9Y8X'),
        candidateId: 'cand-1',
        vacancyId: 'vac-1',
        initialHistoryId: 'hist-1',
        candidateNameSnapshot: 'Budi Santoso',
        privacyConsentAt: new Date('2026-12-03T04:00:00.000Z'),
        privacyPolicyVersion: 'v1.0',
      };

      assert.throws(
        () => JobApplication.createPublicSubmission({ ...base, candidateNameSnapshot: 'A' }),
        InvalidApplicationSubmissionException,
      );
      assert.throws(
        () =>
          JobApplication.createPublicSubmission({
            ...base,
            candidatePhoneSnapshot: '1'.repeat(31),
          }),
        InvalidApplicationSubmissionException,
      );
      assert.throws(
        () =>
          JobApplication.createPublicSubmission({
            ...base,
            coverLetter: 'x'.repeat(10001),
          }),
        InvalidApplicationSubmissionException,
      );
      assert.throws(
        () =>
          JobApplication.createPublicSubmission({
            ...base,
            privacyConsentAt: new Date('invalid'),
          }),
        InvalidApplicationSubmissionException,
      );
      assert.throws(
        () =>
          JobApplication.createPublicSubmission({
            ...base,
            privacyPolicyVersion: '   ',
          }),
        InvalidApplicationSubmissionException,
      );
      assert.throws(
        () =>
          JobApplication.createPublicSubmission({
            ...base,
            privacyPolicyVersion: 'v'.repeat(21),
          }),
        InvalidApplicationSubmissionException,
      );
    });

    it('should preserve existing operational and submission metadata losslessly on rehydration (including whitespace/empty coverLetter) and stage transitions', () => {
      const appliedAt = new Date('2026-11-20T08:00:00.000Z');
      const stageChangedAt = new Date('2026-11-21T09:00:00.000Z');
      const consentAt = new Date('2026-11-20T07:59:00.000Z');

      const rehydrated = new JobApplication({
        id: 'app-rehydrated',
        applicationNumber: ApplicationNumber.create('APP-20261120-K9X2B'),
        candidateId: 'cand-1',
        vacancyId: 'vac-1',
        status: 'SCREENING',
        submittedAt: appliedAt,
        currentStageChangedAt: stageChangedAt,
        assignedRecruiterId: 'rec-42',
        rejectionReason: null,
        withdrawnReason: null,
        candidateNameSnapshot: 'Ani Wijaya',
        candidatePhoneSnapshot: '+628555000111',
        coverLetter: '  Line 1\n  Line 2  ',
        privacyConsentAt: consentAt,
        privacyPolicyVersion: '2026-01',
      });

      assert.strictEqual(rehydrated.assignedRecruiterId, 'rec-42');
      assert.strictEqual(rehydrated.currentStageChangedAt, stageChangedAt);
      assert.strictEqual(rehydrated.candidateNameSnapshot, 'Ani Wijaya');
      assert.strictEqual(rehydrated.candidatePhoneSnapshot, '+628555000111');
      assert.strictEqual(rehydrated.coverLetter, '  Line 1\n  Line 2  ');
      assert.strictEqual(rehydrated.privacyConsentAt, consentAt);
      assert.strictEqual(rehydrated.privacyPolicyVersion, '2026-01');
      assert.strictEqual(rehydrated.hasCompleteSubmissionMetadata(), true);

      const rejectedAt = new Date('2026-11-22T11:00:00.000Z');
      rehydrated.reject(
        'hist-rej-1',
        { id: 'rec-42', roleSlug: 'recruiter', isRecruiter: true },
        'Qualifications mismatch',
        rejectedAt,
      );

      assert.strictEqual(rehydrated.status, 'REJECTED');
      assert.strictEqual(rehydrated.currentStageChangedAt, rejectedAt);
      assert.strictEqual(rehydrated.rejectionReason, 'Qualifications mismatch');
      assert.strictEqual(rehydrated.assignedRecruiterId, 'rec-42');
      assert.strictEqual(rehydrated.candidateNameSnapshot, 'Ani Wijaya');
      assert.strictEqual(rehydrated.coverLetter, '  Line 1\n  Line 2  ');
      assert.strictEqual(rehydrated.privacyPolicyVersion, '2026-01');

      // Empty persisted coverLetter string is preserved losslessly (not silently coerced to null)
      const withEmptyCoverLetter = new JobApplication({
        id: 'app-empty-cl',
        applicationNumber: ApplicationNumber.create('APP-20261120-K9X2C'),
        candidateId: 'cand-1',
        vacancyId: 'vac-1',
        status: 'SUBMITTED',
        submittedAt: appliedAt,
        candidateNameSnapshot: 'Ani Wijaya',
        candidatePhoneSnapshot: null,
        coverLetter: '',
        privacyConsentAt: consentAt,
        privacyPolicyVersion: '2026-01',
      });
      assert.strictEqual(withEmptyCoverLetter.coverLetter, '');
    });

    it('should enforce full submission metadata constraints in hasCompleteSubmissionMetadata() guard (positive, negative, and boundary cases)', () => {
      const now = new Date('2026-12-03T04:00:00.000Z');
      const makeApp = (overrides: Partial<ConstructorParameters<typeof JobApplication>[0]>) =>
        new JobApplication({
          id: 'app-guard',
          applicationNumber: ApplicationNumber.create('APP-20261203-G1234'),
          candidateId: 'cand-1',
          vacancyId: 'vac-1',
          status: 'SUBMITTED',
          submittedAt: now,
          candidateNameSnapshot: 'Li',
          candidatePhoneSnapshot: null,
          coverLetter: null,
          privacyConsentAt: now,
          privacyPolicyVersion: 'v',
          ...overrides,
        });

      // Positive boundary: exact min lengths (name=2, policy=1, phone=null, coverLetter=null)
      assert.strictEqual(makeApp({}).hasCompleteSubmissionMetadata(), true);

      // Positive boundary: exact max lengths (name=255, phone=30, coverLetter=10000, policy=20)
      assert.strictEqual(
        makeApp({
          candidateNameSnapshot: 'A'.repeat(255),
          candidatePhoneSnapshot: '1'.repeat(30),
          coverLetter: 'C'.repeat(10000),
          privacyPolicyVersion: 'P'.repeat(20),
        }).hasCompleteSubmissionMetadata(),
        true,
      );

      // Negative: legacy object missing metadata
      assert.strictEqual(
        makeApp({
          candidateNameSnapshot: null,
          privacyConsentAt: null,
          privacyPolicyVersion: null,
        }).hasCompleteSubmissionMetadata(),
        false,
      );

      // Negative: candidateNameSnapshot violations (<2, >255, whitespace-only, untrimmed)
      assert.strictEqual(makeApp({ candidateNameSnapshot: 'A' }).hasCompleteSubmissionMetadata(), false);
      assert.strictEqual(makeApp({ candidateNameSnapshot: 'A'.repeat(256) }).hasCompleteSubmissionMetadata(), false);
      assert.strictEqual(makeApp({ candidateNameSnapshot: '   ' }).hasCompleteSubmissionMetadata(), false);
      assert.strictEqual(makeApp({ candidateNameSnapshot: '  Budi  ' }).hasCompleteSubmissionMetadata(), false);

      // Negative: candidatePhoneSnapshot violations (>30, empty string, untrimmed)
      assert.strictEqual(makeApp({ candidatePhoneSnapshot: '1'.repeat(31) }).hasCompleteSubmissionMetadata(), false);
      assert.strictEqual(makeApp({ candidatePhoneSnapshot: '' }).hasCompleteSubmissionMetadata(), false);
      assert.strictEqual(makeApp({ candidatePhoneSnapshot: ' +628123 ' }).hasCompleteSubmissionMetadata(), false);

      // Negative: coverLetter > 10,000 chars
      assert.strictEqual(makeApp({ coverLetter: 'C'.repeat(10001) }).hasCompleteSubmissionMetadata(), false);

      // Negative: invalid privacyConsentAt Date
      assert.strictEqual(makeApp({ privacyConsentAt: new Date('invalid') }).hasCompleteSubmissionMetadata(), false);
      assert.strictEqual(makeApp({ privacyConsentAt: null }).hasCompleteSubmissionMetadata(), false);

      // Negative: privacyPolicyVersion violations (empty, whitespace, untrimmed, >20)
      assert.strictEqual(makeApp({ privacyPolicyVersion: '' }).hasCompleteSubmissionMetadata(), false);
      assert.strictEqual(makeApp({ privacyPolicyVersion: '   ' }).hasCompleteSubmissionMetadata(), false);
      assert.strictEqual(makeApp({ privacyPolicyVersion: ' v1.0 ' }).hasCompleteSubmissionMetadata(), false);
      assert.strictEqual(makeApp({ privacyPolicyVersion: 'P'.repeat(21) }).hasCompleteSubmissionMetadata(), false);
    });

    it('should allow null actor ONLY for initial public SUBMITTED history and require actor for internal transitions', () => {
      const publicInitial = new ApplicationStageHistory({
        id: 'hist-init-null',
        applicationId: 'app-1',
        fromStatus: null,
        toStatus: 'SUBMITTED',
        changedById: null,
        reason: 'Public apply',
      });
      assert.strictEqual(publicInitial.changedById, null);

      assert.throws(
        () =>
          new ApplicationStageHistory({
            id: 'hist-internal-null',
            applicationId: 'app-1',
            fromStatus: 'SUBMITTED',
            toStatus: 'SCREENING',
            changedById: null,
          }),
        InvalidStageHistoryActorException,
      );

      assert.throws(
        () =>
          new ApplicationStageHistory({
            id: 'hist-blank-actor',
            applicationId: 'app-1',
            fromStatus: 'SUBMITTED',
            toStatus: 'SCREENING',
            changedById: '   ',
          }),
        InvalidStageHistoryActorException,
      );

      const app = JobApplication.createInitial({
        id: 'app-actor-check',
        applicationNumber: ApplicationNumber.create('APP-20261203-00001'),
        candidateId: 'cand-1',
        vacancyId: 'vac-1',
        initialHistoryId: 'hist-0',
        actorId: null,
      });
      assert.strictEqual(app.stageHistories[0].changedById, null);

      assert.throws(
        () =>
          app.transitionStage({
            toStatus: 'SCREENING',
            historyId: 'hist-1',
            actor: { id: '   ', roleSlug: 'recruiter', isRecruiter: true },
          }),
        InvalidStageHistoryActorException,
      );
    });
  });
});
