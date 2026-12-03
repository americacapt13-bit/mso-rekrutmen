import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  CandidateProfile,
  CandidateIdentity,
  CandidateDeletionNotAllowedException,
  InvalidCandidateNameException,
  InvalidCandidatePhoneException,
} from '../../src/modules/candidate/domain';
import {
  EmailAddress,
  InvalidEmailException,
} from '../../src/modules/identity-access/domain';

describe('Candidate Domain Layer', () => {
  describe('CandidateIdentity Value Object', () => {
    it('should create candidate identity with normalized email and trimmed name', () => {
      const identity = CandidateIdentity.create({
        name: '  Jane Doe  ',
        email: '  Jane.Doe+Applied@Example.COM  ',
        phone: '  +628123456789  ',
      });

      assert.strictEqual(identity.name, 'Jane Doe');
      assert.strictEqual(identity.email.getValue(), 'jane.doe+applied@example.com');
      assert.strictEqual(identity.phone, '+628123456789');
    });

    it('should preserve dots and plus signs in email address', () => {
      const raw = 'candidate.pro+tag.dev@company.com';
      const identity = CandidateIdentity.create({
        name: 'Dev Candidate',
        email: raw,
      });

      assert.strictEqual(identity.email.getValue(), raw);
    });

    it('should enforce name length bounds (2–255 characters)', () => {
      assert.throws(
        () => CandidateIdentity.create({ name: '   ', email: 'test@example.com' }),
        InvalidCandidateNameException,
      );
      assert.throws(
        () => CandidateIdentity.create({ name: '', email: 'test@example.com' }),
        InvalidCandidateNameException,
      );
      assert.throws(
        () => CandidateIdentity.create({ name: ' A ', email: 'test@example.com' }),
        InvalidCandidateNameException,
      );
      assert.throws(
        () => CandidateIdentity.create({ name: 'A'.repeat(256), email: 'test@example.com' }),
        InvalidCandidateNameException,
      );

      const minName = CandidateIdentity.create({ name: 'Li', email: 'li@example.com' });
      assert.strictEqual(minName.name, 'Li');

      const maxName = CandidateIdentity.create({
        name: 'A'.repeat(255),
        email: 'max@example.com',
      });
      assert.strictEqual(maxName.name.length, 255);
    });

    it('should enforce email format and maximum 255 characters', () => {
      assert.throws(
        () => CandidateIdentity.create({ name: 'Valid Name', email: 'invalid-email' }),
        InvalidEmailException,
      );
      const longEmail = `${'a'.repeat(245)}@example.com`; // 257 chars
      assert.throws(
        () => CandidateIdentity.create({ name: 'Valid Name', email: longEmail }),
        InvalidEmailException,
      );
    });

    it('should enforce phone maximum 30 characters and normalize blank phone to null', () => {
      const blankPhone = CandidateIdentity.create({
        name: 'Jane Doe',
        email: 'jane@example.com',
        phone: '   ',
      });
      assert.strictEqual(blankPhone.phone, null);

      const exactMaxPhone = CandidateIdentity.create({
        name: 'Jane Doe',
        email: 'jane@example.com',
        phone: '+'.padEnd(30, '1'),
      });
      assert.strictEqual(exactMaxPhone.phone?.length, 30);

      assert.throws(
        () =>
          CandidateIdentity.create({
            name: 'Jane Doe',
            email: 'jane@example.com',
            phone: '+'.padEnd(31, '1'),
          }),
        InvalidCandidatePhoneException,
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
      assert.strictEqual(profile.email.getValue(), 'john.cand+test@example.com');
      assert.strictEqual(profile.summary, null);
      assert.strictEqual(profile.headline, null);
      assert.strictEqual(profile.dateOfBirth, null);
      assert.strictEqual(profile.address, null);
      assert.strictEqual(profile.linkedinUrl, null);
      assert.strictEqual(profile.portfolioUrl, null);
    });

    it('should preserve all existing database fields losslessly during rehydration without silent trimming or empty-to-null conversion', () => {
      const dob = new Date('1995-04-12T00:00:00.000Z');
      const createdAt = new Date('2026-01-10T08:00:00.000Z');
      const updatedAt = new Date('2026-01-15T09:30:00.000Z');

      const profile = new CandidateProfile({
        id: 'cand-rehydrated',
        userId: null,
        name: '  Siti Rahma  ',
        email: EmailAddress.create('siti.rahma@example.com'),
        phone: ' +628111222333 ',
        dateOfBirth: dob,
        address: '  Jl. Sudirman No. 10,\nJakarta  ',
        linkedinUrl: ' https://linkedin.com/in/siti-rahma ',
        portfolioUrl: '',
        summary: '  Backend engineer with 6 years experience  ',
        createdAt,
        updatedAt,
      });

      assert.strictEqual(profile.name, '  Siti Rahma  ');
      assert.strictEqual(profile.phone, ' +628111222333 ');
      assert.strictEqual(profile.dateOfBirth?.toISOString(), dob.toISOString());
      assert.strictEqual(profile.address, '  Jl. Sudirman No. 10,\nJakarta  ');
      assert.strictEqual(profile.linkedinUrl, ' https://linkedin.com/in/siti-rahma ');
      assert.strictEqual(profile.portfolioUrl, '');
      assert.strictEqual(profile.summary, '  Backend engineer with 6 years experience  ');
      assert.strictEqual(profile.headline, '  Backend engineer with 6 years experience  ');
      assert.strictEqual(profile.createdAt, createdAt);
      assert.strictEqual(profile.updatedAt, updatedAt);
    });

    it('should maintain headline backward compatibility with summary taking precedence losslessly', () => {
      const legacyOnly = new CandidateProfile({
        id: 'cand-legacy',
        name: 'Legacy User',
        email: EmailAddress.create('legacy@example.com'),
        headline: '  Senior QA Engineer  ',
      });
      assert.strictEqual(legacyOnly.summary, '  Senior QA Engineer  ');
      assert.strictEqual(legacyOnly.headline, '  Senior QA Engineer  ');

      const bothProvided = new CandidateProfile({
        id: 'cand-both',
        name: 'Both User',
        email: EmailAddress.create('both@example.com'),
        summary: 'Primary summary value',
        headline: 'Deprecated headline value',
      });
      assert.strictEqual(bothProvided.summary, 'Primary summary value');
      assert.strictEqual(bothProvided.headline, 'Primary summary value');

      const explicitNullSummary = new CandidateProfile({
        id: 'cand-null-summary',
        name: 'Null Summary User',
        email: EmailAddress.create('null-summary@example.com'),
        summary: null,
        headline: 'Should be overridden by explicit summary',
      });
      assert.strictEqual(explicitNullSummary.summary, null);
      assert.strictEqual(explicitNullSummary.headline, null);

      const explicitEmptySummary = new CandidateProfile({
        id: 'cand-empty-summary',
        name: 'Empty Summary User',
        email: EmailAddress.create('empty-summary@example.com'),
        summary: '',
        headline: 'Deprecated headline should not overwrite explicit empty summary',
      });
      assert.strictEqual(explicitEmptySummary.summary, '');
      assert.strictEqual(explicitEmptySummary.headline, '');
    });

    it('should preserve extended persisted profile fields losslessly when unrelated updates (updateEmail / updateDetails) are called', () => {
      const dob = new Date('1994-06-20T00:00:00.000Z');
      const profile = new CandidateProfile({
        id: 'cand-preserve',
        name: 'Initial Name',
        email: EmailAddress.create('preserve@example.com'),
        phone: '+6281234567',
        dateOfBirth: dob,
        address: '  Bandung, West Java  ',
        linkedinUrl: ' https://linkedin.com/in/initial ',
        portfolioUrl: '',
        summary: '  Old persisted summary  ',
      });

      const emailUpdatedAt = new Date('2026-12-03T09:00:00.000Z');
      profile.updateEmail(EmailAddress.create('corrected@example.com'), emailUpdatedAt);
      assert.strictEqual(profile.email.getValue(), 'corrected@example.com');
      assert.strictEqual(profile.summary, '  Old persisted summary  ');
      assert.strictEqual(profile.address, '  Bandung, West Java  ');
      assert.strictEqual(profile.linkedinUrl, ' https://linkedin.com/in/initial ');
      assert.strictEqual(profile.portfolioUrl, '');

      const updatedAt = new Date('2026-12-03T10:00:00.000Z');
      profile.updateDetails('  Updated Name  ', ' +6289876543 ', ' New summary ', updatedAt);

      assert.strictEqual(profile.name, 'Updated Name');
      assert.strictEqual(profile.phone, '+6289876543');
      assert.strictEqual(profile.summary, 'New summary');
      assert.strictEqual(profile.headline, 'New summary');
      assert.strictEqual(profile.dateOfBirth?.toISOString(), dob.toISOString());
      assert.strictEqual(profile.address, '  Bandung, West Java  ');
      assert.strictEqual(profile.linkedinUrl, ' https://linkedin.com/in/initial ');
      assert.strictEqual(profile.portfolioUrl, '');
      assert.strictEqual(profile.updatedAt, updatedAt);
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

