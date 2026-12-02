import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  EmailAddress,
  User,
  USER_STATUS,
  UserSession,
  UserAccessPolicy,
  InvalidEmailException,
  UserSuspendedException,
  UserDeactivatedException,
  UserPendingVerificationException,
  SessionExpiredException,
  SessionRevokedException,
} from '../../src/modules/identity-access/domain';

describe('Identity & Access Domain Layer', () => {
  describe('EmailAddress Value Object', () => {
    it('should normalize email by trimming and lowercasing', () => {
      const email = EmailAddress.create('  John.Doe+Recruitment@MSO.CO.ID  ');
      assert.strictEqual(email.value, 'john.doe+recruitment@mso.co.id');
    });

    it('should preserve dots and plus addressing signs in local-part', () => {
      const raw = 'candidate.john+test.tag123@example.com';
      const email = EmailAddress.create(raw);
      assert.strictEqual(email.value, raw);
    });

    it('should reject invalid email formats', () => {
      assert.throws(() => EmailAddress.create(''), InvalidEmailException);
      assert.throws(() => EmailAddress.create('invalid-email'), InvalidEmailException);
      assert.throws(() => EmailAddress.create('user@'), InvalidEmailException);
      assert.throws(() => EmailAddress.create('@domain.com'), InvalidEmailException);
      assert.throws(() => EmailAddress.create('user@domain'), InvalidEmailException);
      assert.throws(() => EmailAddress.create('a'.repeat(250) + '@example.com'), InvalidEmailException);
    });

    it('should correctly compare equality', () => {
      const email1 = EmailAddress.create('Test.User+1@example.com');
      const email2 = EmailAddress.create('test.user+1@example.com');
      const email3 = EmailAddress.create('other@example.com');

      assert.strictEqual(email1.equals(email2), true);
      assert.strictEqual(email1.equals(email3), false);
    });
  });

  describe('User Entity & UserAccessPolicy', () => {
    const validEmail = EmailAddress.create('user@example.com');

    it('should allow login for ACTIVE user', () => {
      const user = new User({
        id: 'usr-1',
        email: validEmail,
        name: 'Active User',
        status: USER_STATUS.ACTIVE,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      assert.strictEqual(user.isActive(), true);
      assert.strictEqual(user.canAuthenticate(), true);
      assert.doesNotThrow(() => UserAccessPolicy.assertCanLogin(user));
    });

    it('should reject login for PENDING_VERIFICATION user', () => {
      const user = new User({
        id: 'usr-2',
        email: validEmail,
        name: 'Pending User',
        status: USER_STATUS.PENDING_VERIFICATION,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      assert.strictEqual(user.canAuthenticate(), false);
      assert.throws(
        () => UserAccessPolicy.assertCanLogin(user),
        UserPendingVerificationException,
      );
    });

    it('should reject login for SUSPENDED user', () => {
      const user = new User({
        id: 'usr-3',
        email: validEmail,
        name: 'Suspended User',
        status: USER_STATUS.SUSPENDED,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      assert.strictEqual(user.canAuthenticate(), false);
      assert.throws(
        () => UserAccessPolicy.assertCanLogin(user),
        UserSuspendedException,
      );
    });

    it('should reject login for DEACTIVATED user', () => {
      const user = new User({
        id: 'usr-4',
        email: validEmail,
        name: 'Deactivated User',
        status: USER_STATUS.DEACTIVATED,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      assert.strictEqual(user.canAuthenticate(), false);
      assert.throws(
        () => UserAccessPolicy.assertCanLogin(user),
        UserDeactivatedException,
      );
    });

    it('should support lifecycle transitions: suspend, activate, deactivate', () => {
      const user = new User({
        id: 'usr-5',
        email: validEmail,
        name: 'User 5',
        status: USER_STATUS.ACTIVE,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      user.suspend();
      assert.strictEqual(user.status, USER_STATUS.SUSPENDED);

      user.activate();
      assert.strictEqual(user.status, USER_STATUS.ACTIVE);

      user.deactivate();
      assert.strictEqual(user.status, USER_STATUS.DEACTIVATED);
    });
  });

  describe('UserSession Entity', () => {
    it('should create an active session with correct default 14-day sliding and 30-day absolute expiries', () => {
      const now = new Date('2026-11-01T00:00:00Z');
      const session = UserSession.createInitial({
        id: 'sess-1',
        userId: 'usr-1',
        tokenFamilyId: 'tf-1',
        refreshTokenHash: 'hash-1',
        now,
      });

      assert.strictEqual(session.isValid(now), true);
      assert.strictEqual(session.isRevoked(), false);

      // 14 days sliding
      const expectedSliding = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);
      assert.strictEqual(session.expiresAt.getTime(), expectedSliding.getTime());

      // 30 days absolute
      const expectedAbsolute = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
      assert.strictEqual(session.absoluteExpiresAt.getTime(), expectedAbsolute.getTime());
    });

    it('should rotate refresh token and extend sliding expiry up to absolute ceiling', () => {
      const now = new Date('2026-11-01T00:00:00Z');
      const session1 = UserSession.createInitial({
        id: 'sess-1',
        userId: 'usr-1',
        tokenFamilyId: 'tf-1',
        refreshTokenHash: 'hash-initial',
        now,
      });

      // Advance 5 days and rotate (within 14d)
      const day5 = new Date('2026-11-06T00:00:00Z');
      const session2 = session1.rotate('sess-2', 'hash-rotated-1', 'Agent-1', '127.0.0.1', day5);

      // Old session is revoked as ROTATED
      assert.strictEqual(session1.isRevoked(), true);
      assert.strictEqual(session1.revokeReason, 'ROTATED');

      // New session has same tokenFamilyId and preserved absolute expiry
      assert.strictEqual(session2.tokenFamilyId, session1.tokenFamilyId);
      assert.strictEqual(session2.refreshTokenHash, 'hash-rotated-1');
      assert.strictEqual(session2.lastUsedAt.getTime(), day5.getTime());

      // New sliding should be day 5 + 14 days = day 19 (Nov 20)
      const expectedSlidingDay19 = new Date('2026-11-20T00:00:00Z');
      assert.strictEqual(session2.expiresAt.getTime(), expectedSlidingDay19.getTime());

      // Advance 10 days to day 15 (Nov 16, within session2's Nov 20 sliding)
      const day15 = new Date('2026-11-16T00:00:00Z');
      const session3 = session2.rotate('sess-3', 'hash-rotated-2', 'Agent-1', '127.0.0.1', day15);

      // Advance 10 days to day 25 (Nov 26, within session3's Nov 30 sliding)
      // Sliding would normally be Nov 26 + 14d = Dec 10, BUT absolute is Nov 1 + 30d = Dec 1!
      const day25 = new Date('2026-11-26T00:00:00Z');
      const session4 = session3.rotate('sess-4', 'hash-rotated-3', 'Agent-1', '127.0.0.1', day25);

      // Should be capped at absolute expiry (Dec 1)
      const absoluteDec1 = session4.absoluteExpiresAt;
      assert.strictEqual(session4.expiresAt.getTime(), absoluteDec1.getTime());
    });

    it('should fail rotation if session is revoked', () => {
      const session = UserSession.createInitial({
        id: 'sess-1',
        userId: 'usr-1',
        tokenFamilyId: 'tf-1',
        refreshTokenHash: 'hash-initial',
        now: new Date(),
      });

      session.revoke('USER_LOGOUT');
      assert.strictEqual(session.isRevoked(), true);
      assert.throws(() => session.rotate('sess-2', 'new-hash'), SessionRevokedException);
    });

    it('should fail rotation if session is past sliding expiry', () => {
      const created = new Date('2026-11-01T00:00:00Z');
      const session = UserSession.createInitial({
        id: 'sess-1',
        userId: 'usr-1',
        tokenFamilyId: 'tf-1',
        refreshTokenHash: 'hash-initial',
        now: created,
      });

      const day15 = new Date('2026-11-16T00:00:00Z'); // 15 days later (sliding expired)
      assert.strictEqual(session.isExpired(day15), true);
      assert.throws(
        () => session.rotate('sess-2', 'new-hash', null, null, day15),
        SessionExpiredException,
      );
    });

    it('should fail rotation if session is past absolute expiry', () => {
      const created = new Date('2026-11-01T00:00:00Z');
      let currentSession = UserSession.createInitial({
        id: 'sess-1',
        userId: 'usr-1',
        tokenFamilyId: 'tf-1',
        refreshTokenHash: 'hash-initial',
        now: created,
      });

      // Keep rotating every 5 days
      currentSession = currentSession.rotate('sess-2', 'hash-2', null, null, new Date('2026-11-10T00:00:00Z'));
      currentSession = currentSession.rotate('sess-3', 'hash-3', null, null, new Date('2026-11-20T00:00:00Z'));
      currentSession = currentSession.rotate('sess-4', 'hash-4', null, null, new Date('2026-11-29T00:00:00Z'));

      const day31 = new Date('2026-12-02T00:00:00Z'); // 31 days from creation
      assert.strictEqual(currentSession.isExpired(day31), true);
      assert.throws(
        () => currentSession.rotate('sess-5', 'new-hash', null, null, day31),
        SessionExpiredException,
      );
    });
  });
});
