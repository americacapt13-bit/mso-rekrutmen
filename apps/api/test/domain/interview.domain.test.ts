import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  Interview,
  InterviewPanelist,
  InterviewCompletionPolicy,
  InterviewCannotBeCompletedException,
  InterviewAlreadyCancelledException,
  InterviewAlreadyCompletedException,
  InterviewPanelistRequiredException,
  InvalidInterviewCancellationException,
} from '../../src/modules/interview/domain';

describe('Interview Domain Layer', () => {
  const panelist1 = new InterviewPanelist({
    id: 'pan-1',
    interviewId: 'int-1',
    interviewerId: 'user-interviewer-1',
  });

  const panelist2 = new InterviewPanelist({
    id: 'pan-2',
    interviewId: 'int-1',
    interviewerId: 'user-interviewer-2',
  });

  describe('InterviewCompletionPolicy', () => {
    it('should allow completion when all assigned interviewers have submitted feedback', () => {
      const assigned = ['user-1', 'user-2'];
      const submitted = ['user-1', 'user-2'];

      const evalResult = InterviewCompletionPolicy.evaluate(assigned, submitted);
      assert.strictEqual(evalResult.canComplete, true);
      assert.strictEqual(evalResult.missingInterviewerIds.length, 0);
      assert.doesNotThrow(() => InterviewCompletionPolicy.assertCanComplete('int-1', assigned, submitted));
    });

    it('should BLOCK completion when one or more interviewers have not submitted feedback', () => {
      const assigned = ['user-1', 'user-2', 'user-3'];
      const submitted = ['user-1', 'user-2']; // user-3 missing

      const evalResult = InterviewCompletionPolicy.evaluate(assigned, submitted);
      assert.strictEqual(evalResult.canComplete, false);
      assert.deepStrictEqual(evalResult.missingInterviewerIds, ['user-3']);

      assert.throws(
        () => InterviewCompletionPolicy.assertCanComplete('int-1', assigned, submitted),
        InterviewCannotBeCompletedException,
      );
    });
  });

  describe('Interview Entity Multi-Panelist Management', () => {
    it('should add, check, and remove panelists on a SCHEDULED interview', () => {
      const interview = new Interview({
        id: 'int-10',
        applicationId: 'app-1',
        title: 'Technical Round 1',
        round: 1,
        status: 'SCHEDULED',
        scheduledStartsAt: new Date('2026-11-20T10:00:00Z'),
        scheduledEndsAt: new Date('2026-11-20T11:00:00Z'),
      });

      assert.strictEqual(interview.assignedInterviewerIds.length, 0);

      interview.addPanelist(panelist1);
      interview.addPanelist(panelist2);

      assert.strictEqual(interview.assignedInterviewerIds.length, 2);
      assert.strictEqual(interview.isPanelistAssigned('user-interviewer-1'), true);
      assert.strictEqual(interview.isPanelistAssigned('user-interviewer-2'), true);

      interview.removePanelist('user-interviewer-1');
      assert.strictEqual(interview.assignedInterviewerIds.length, 1);
      assert.strictEqual(interview.isPanelistAssigned('user-interviewer-1'), false);
    });
  });

  describe('Interview Cancellation', () => {
    it('should require a non-empty cancellation reason', () => {
      const interview = new Interview({
        id: 'int-20',
        applicationId: 'app-1',
        title: 'Culture Fit Round',
        round: 2,
        status: 'SCHEDULED',
        scheduledStartsAt: new Date('2026-11-20T14:00:00Z'),
        scheduledEndsAt: new Date('2026-11-20T15:00:00Z'),
      });

      assert.throws(
        () => interview.cancel('rec-1', '   '),
        InvalidInterviewCancellationException,
      );
      assert.throws(
        () => interview.cancel('rec-1', ''),
        InvalidInterviewCancellationException,
      );
    });

    it('should successfully cancel with valid reason and record cancellation metadata', () => {
      const interview = new Interview({
        id: 'int-21',
        applicationId: 'app-1',
        title: 'Manager Round',
        round: 2,
        status: 'SCHEDULED',
        scheduledStartsAt: new Date('2026-11-20T14:00:00Z'),
        scheduledEndsAt: new Date('2026-11-20T15:00:00Z'),
      });

      const cancelTime = new Date('2026-11-19T09:00:00Z');
      interview.cancel('rec-1', 'Candidate requested rescheduling due to personal emergency', cancelTime);

      assert.strictEqual(interview.status, 'CANCELLED');
      assert.strictEqual(interview.cancellationReason, 'Candidate requested rescheduling due to personal emergency');
      assert.strictEqual(interview.cancelledById, 'rec-1');
      assert.strictEqual(interview.cancelledAt?.getTime(), cancelTime.getTime());
    });

    it('should PREVENT completing an already cancelled interview', () => {
      const interview = new Interview({
        id: 'int-22',
        applicationId: 'app-1',
        title: 'Final Round',
        round: 3,
        status: 'SCHEDULED',
        scheduledStartsAt: new Date('2026-11-20T14:00:00Z'),
        scheduledEndsAt: new Date('2026-11-20T15:00:00Z'),
        panelists: [panelist1],
      });

      interview.cancel('rec-1', 'Interview cancelled');

      assert.throws(
        () => interview.complete(['user-interviewer-1']),
        InterviewAlreadyCancelledException,
      );
    });
  });

  describe('Interview Completion Gating', () => {
    it('should reject completing an interview without assigned panelists', () => {
      const interview = new Interview({
        id: 'int-30',
        applicationId: 'app-1',
        title: 'Round without panelist',
        round: 1,
        status: 'SCHEDULED',
        scheduledStartsAt: new Date('2026-11-20T10:00:00Z'),
        scheduledEndsAt: new Date('2026-11-20T11:00:00Z'),
      });

      assert.throws(
        () => interview.complete([]),
        InterviewPanelistRequiredException,
      );
    });

    it('should reject completion if any assigned panelist has not submitted feedback', () => {
      const interview = new Interview({
        id: 'int-31',
        applicationId: 'app-1',
        title: 'Panel Interview',
        round: 1,
        status: 'SCHEDULED',
        scheduledStartsAt: new Date('2026-11-20T10:00:00Z'),
        scheduledEndsAt: new Date('2026-11-20T11:00:00Z'),
        panelists: [panelist1, panelist2],
      });

      // Only panelist 1 has submitted
      assert.throws(
        () => interview.complete(['user-interviewer-1']),
        InterviewCannotBeCompletedException,
      );
    });

    it('should successfully complete when ALL panelists have submitted feedback', () => {
      const interview = new Interview({
        id: 'int-32',
        applicationId: 'app-1',
        title: 'Panel Interview',
        round: 1,
        status: 'SCHEDULED',
        scheduledStartsAt: new Date('2026-11-20T10:00:00Z'),
        scheduledEndsAt: new Date('2026-11-20T11:00:00Z'),
        panelists: [panelist1, panelist2],
      });

      const completeTime = new Date('2026-11-20T12:00:00Z');
      interview.complete(['user-interviewer-1', 'user-interviewer-2'], completeTime);

      assert.strictEqual(interview.status, 'COMPLETED');
      assert.strictEqual(interview.completedAt?.getTime(), completeTime.getTime());

      // Attempting to complete again should throw InterviewAlreadyCompletedException
      assert.throws(
        () => interview.complete(['user-interviewer-1', 'user-interviewer-2']),
        InterviewAlreadyCompletedException,
      );
    });
  });
});

