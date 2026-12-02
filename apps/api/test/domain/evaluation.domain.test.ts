import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  FeedbackScore,
  FeedbackRecommendation,
  InterviewFeedback,
  FeedbackRevision,
  FeedbackRevisionRequest,
  FeedbackRevisionPolicy,
  FeedbackRevisionNotAllowedException,
  FeedbackAlreadySubmittedException,
  InvalidFeedbackScoreException,
  InvalidFeedbackRecommendationException,
} from '../../src/modules/evaluation/domain';

describe('Evaluation Domain Layer', () => {
  const interviewerId = 'user-interviewer-1';
  const score4 = FeedbackScore.create(4);
  const recYes = FeedbackRecommendation.create('YES');

  describe('FeedbackScore Value Object', () => {
    it('should create valid integer scores between 1 and 5', () => {
      for (let s = 1; s <= 5; s++) {
        const score = FeedbackScore.create(s);
        assert.strictEqual(score.getValue(), s);
      }
    });

    it('should reject scores out of range or non-integers', () => {
      assert.throws(() => FeedbackScore.create(0), InvalidFeedbackScoreException);
      assert.throws(() => FeedbackScore.create(6), InvalidFeedbackScoreException);
      assert.throws(() => FeedbackScore.create(3.5), InvalidFeedbackScoreException);
      assert.throws(() => FeedbackScore.create(-1), InvalidFeedbackScoreException);
    });
  });

  describe('FeedbackRecommendation Value Object', () => {
    it('should create and normalize canonical recommendations and hire aliases', () => {
      assert.strictEqual(FeedbackRecommendation.create('STRONG_YES').getValue(), 'STRONG_YES');
      assert.strictEqual(FeedbackRecommendation.create('strong_hire').getValue(), 'STRONG_YES');
      assert.strictEqual(FeedbackRecommendation.create('HIRE').getValue(), 'YES');
      assert.strictEqual(FeedbackRecommendation.create('NO_HIRE').getValue(), 'NO');
      assert.strictEqual(FeedbackRecommendation.create('STRONG_NO_HIRE').getValue(), 'STRONG_NO');
      assert.strictEqual(FeedbackRecommendation.create('HOLD').getValue(), 'HOLD');
    });

    it('should reject unknown recommendation strings', () => {
      assert.throws(() => FeedbackRecommendation.create('MAYBE'), InvalidFeedbackRecommendationException);
      assert.throws(() => FeedbackRecommendation.create(''), InvalidFeedbackRecommendationException);
    });
  });

  describe('InterviewFeedback Entity & Direct Modification Block', () => {
    it('should create initial feedback representing Version 1', () => {
      const feedback = new InterviewFeedback({
        id: 'fb-1',
        interviewId: 'int-1',
        interviewerId,
        score: score4,
        recommendation: recYes,
        strengths: 'Strong communication and problem solving',
        weaknesses: 'Limited experience with Kafka',
      });

      assert.strictEqual(feedback.id, 'fb-1');
      assert.strictEqual(feedback.interviewerId, interviewerId);
      assert.strictEqual(feedback.revisionsCount, 0);
      assert.strictEqual(feedback.activeVersion, 1);

      const active = feedback.getActiveFeedback();
      assert.strictEqual(active.version, 1);
      assert.strictEqual(active.isRevised, false);
      assert.strictEqual(active.score.getValue(), 4);
      assert.strictEqual(active.recommendation.getValue(), 'YES');
    });

    it('should STRICTLY BLOCK direct in-place update (locked feedback)', () => {
      const feedback = new InterviewFeedback({
        id: 'fb-2',
        interviewId: 'int-1',
        interviewerId,
        score: score4,
        recommendation: recYes,
      });

      assert.throws(
        () => feedback.directUpdate(),
        FeedbackAlreadySubmittedException,
      );
    });
  });

  describe('Feedback Revision Invariants & Non-Approval Workflow', () => {
    it('should ALLOW authoring interviewer to submit revisions with sequential versioning', () => {
      const feedback = new InterviewFeedback({
        id: 'fb-3',
        interviewId: 'int-1',
        interviewerId,
        score: score4,
        recommendation: recYes,
      });

      // Revision 1 (creates Version 2)
      const score5 = FeedbackScore.create(5);
      const recStrongYes = FeedbackRecommendation.create('STRONG_YES');
      const rev1 = feedback.addRevision({
        revisionId: 'rev-1',
        revisedById: interviewerId,
        score: score5,
        recommendation: recStrongYes,
        strengths: 'Candidate clarified Kafka questions in follow-up note',
        revisionReason: 'Updated assessment after technical clarification',
      });

      assert.strictEqual(rev1.version, 2);
      assert.strictEqual(feedback.activeVersion, 2);
      assert.strictEqual(feedback.revisionsCount, 1);

      const activeSnapshot = feedback.getActiveFeedback();
      assert.strictEqual(activeSnapshot.version, 2);
      assert.strictEqual(activeSnapshot.isRevised, true);
      assert.strictEqual(activeSnapshot.score.getValue(), 5);
      assert.strictEqual(activeSnapshot.recommendation.getValue(), 'STRONG_YES');

      // Revision 2 (creates Version 3)
      const rev2 = feedback.addRevision({
        revisionId: 'rev-2',
        revisedById: interviewerId,
        score: score5,
        recommendation: recStrongYes,
        strengths: 'Final calibrated comments',
        revisionReason: 'Minor phrasing polish',
      });

      assert.strictEqual(rev2.version, 3);
      assert.strictEqual(feedback.activeVersion, 3);
      assert.strictEqual(feedback.revisionsCount, 2);
    });

    it('should STRICTLY FORBID another user (e.g. HR Manager or other Recruiter) from submitting revisions', () => {
      const feedback = new InterviewFeedback({
        id: 'fb-4',
        interviewId: 'int-1',
        interviewerId,
        score: score4,
        recommendation: recYes,
      });

      const unauthorizedActorId = 'hr-manager-user-99';

      assert.throws(
        () =>
          feedback.addRevision({
            revisionId: 'rev-x',
            revisedById: unauthorizedActorId,
            score: FeedbackScore.create(2),
            recommendation: FeedbackRecommendation.create('NO'),
            revisionReason: 'HR Manager attempting to change score',
          }),
        FeedbackRevisionNotAllowedException,
      );
    });

    it('should support Revision Request tickets (non-approval workflow: REQUESTED -> RESPONDED -> CLOSED)', () => {
      const req = new FeedbackRevisionRequest({
        id: 'rev-req-1',
        feedbackId: 'fb-1',
        requestedById: 'hr-1',
        interviewerId,
        requestReason: 'Please elaborate on system architecture answers',
        status: 'REQUESTED',
      });

      assert.strictEqual(req.isPending(), true);
      assert.strictEqual(req.status, 'REQUESTED');

      // Interviewer responds
      req.markResponded();
      assert.strictEqual(req.status, 'RESPONDED');
      assert.strictEqual(req.isPending(), false);

      // HR Manager closes the clarification ticket
      req.close();
      assert.strictEqual(req.status, 'CLOSED');
    });
  });
});

