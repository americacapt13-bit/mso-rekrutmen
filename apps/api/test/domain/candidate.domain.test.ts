import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  CandidateProfile,
  CandidateIdentity,
  CandidateDeletionNotAllowedException,
  InvalidCandidateNameException,
} from '../../src/modules/candidate/domain';
import { InvalidEmailException } from '../../src/modules/identity-access/domain';

describe('Candidate Domain Layer', () => {
  describe('CandidateIdentity Value Object', () => {
    it('should create candidate identity with normalized email and trimmed name', () => {
      const identity = CandidateIdentity.create({
        name: '  Jane Doe  ',
        email: '  Jane.Doe+Applied@Example.COM  ',
        phone: '  +628123456789  ',
      });

      assert.strictEqual(identity.name, 'Jane Doe');
      assert.strictEqual(identity.email.value, 'jane.doe+applied@example.com');
      assert.strictEqual(identity.phone, '+628123456789');
    });

    it('should preserve dots and plus signs in email address', () => {
      const raw = 'candidate.pro+tag.dev@company.com';
      const identity = CandidateIdentity.create({
        name: 'Dev Candidate',
        email: raw,
      });

      assert.strictEqual(identity.email.value, raw);
    });

    it('should reject invalid or blank names', () => {
      assert.throws(
        () => CandidateIdentity.create({ name: '   ', email: 'test@example.com' }),
        InvalidCandidateNameException,
      );
      assert.throws(
        () => CandidateIdentity.create({ name: '', email: 'test@example.com' }),
        InvalidCandidateNameException,
      );
    });

    it('should reject invalid email format', () => {
      assert.throws(
        () => CandidateIdentity.create({ name: 'Valid Name', email: 'invalid-email' }),
        InvalidEmailException,
      );
    });
  });

  describe('CandidateProfile Entity', () => {
    it('should create candidate profile from identity as guest candidate', () => {
      const identity = CandidateIdentity.create({
        name: 'John Candidate',
        email: 'john.cand+test@example.com',
        phone: '0812345678',
      });

      const profile = CandidateProfile.createFromIdentity('cand-1', identity);

      assert.strictEqual(profile.id, 'cand-1');
      assert.strictEqual(profile.isGuestCandidate(), true);
      assert.strictEqual(profile.userId, null);
      assert.strictEqual(profile.name, 'John Candidate');
      assert.strictEqual(profile.email.value, 'john.cand+test@example.com');
    });

    it('should allow linking to internal User when user account is created', () => {
      const identity = CandidateIdentity.create({
        name: 'John Candidate',
        email: 'john.cand+test@example.com',
      });

      const profile = CandidateProfile.createFromIdentity('cand-1', identity);
      assert.strictEqual(profile.isGuestCandidate(), true);

      profile.linkToUser('usr-100');
      assert.strictEqual(profile.isGuestCandidate(), false);
      assert.strictEqual(profile.userId, 'usr-100');
    });

    it('should STRICTLY BLOCK deletion of candidate profiles to protect audit trail', () => {
      const identity = CandidateIdentity.create({
        name: 'Historical Candidate',
        email: 'historical@example.com',
      });

      const profile = CandidateProfile.createFromIdentity('cand-2', identity);

      assert.throws(
        () => profile.delete(),
        CandidateDeletionNotAllowedException,
      );
    });
  });
});

