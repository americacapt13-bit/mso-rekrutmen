import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  InvalidPrivacyPolicyContentException,
  InvalidPrivacyPolicyInputException,
  InvalidPrivacyPolicyRevisionException,
  InvalidPrivacyPolicyTimestampException,
  InvalidPrivacyPolicyTransitionException,
  InvalidPrivacyPolicyVersionException,
  PRIVACY_POLICY_MAX_CONTENT_UTF8_BYTES,
  PRIVACY_POLICY_MAX_REVISION,
  PrivacyPolicy,
  PrivacyPolicyContentFormat,
  PrivacyPolicyStatus,
  PrivacyPolicyVersion,
  PublishedPolicyImmutableException,
} from '../../src/modules/privacy-policy/domain';
import {
  ApplicationNumber,
  JobApplication,
} from '../../src/modules/application/domain';

const POLICY_ID = '11111111-1111-4111-8111-111111111111';
const CREATOR_ID = '22222222-2222-4222-8222-222222222222';
const EDITOR_ID = '33333333-3333-4333-8333-333333333333';
const PUBLISHER_ID = '44444444-4444-4444-8444-444444444444';
const VALID_SHA256 = 'a'.repeat(64);
const UPDATED_SHA256 = 'b'.repeat(64);
const CREATED_AT = new Date('2026-12-05T10:00:00.000Z');
const UPDATED_AT = new Date('2026-12-05T11:00:00.000Z');
const PUBLISHED_AT = new Date('2026-12-05T12:00:00.000Z');
const ARCHIVED_AT = new Date('2026-12-06T12:00:00.000Z');

function createSampleDraft(overrides?: {
  version?: string;
  title?: string;
  content?: string;
  contentSha256?: string;
  changeNotes?: string | null;
  createdAt?: Date;
}): PrivacyPolicy {
  return PrivacyPolicy.createDraft({
    id: POLICY_ID,
    version: overrides?.version ?? '1.0',
    title: overrides?.title ?? 'Recruitment Privacy Policy',
    content: overrides?.content ?? '## Privacy Policy\n\nWe protect applicant data.',
    contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
    contentSha256: overrides?.contentSha256 ?? VALID_SHA256,
    changeNotes: overrides?.changeNotes ?? 'Initial draft',
    createdById: CREATOR_ID,
    createdAt: overrides?.createdAt ?? CREATED_AT,
  });
}

describe('Stage 4B.6A.3 — PrivacyPolicy Domain Unit Tests', () => {
  it('DM-02: validates all canonical and invalid PrivacyPolicyVersion formats and compares numerically (1.10 > 1.9)', () => {
    const validCases = [
      '1.0',
      '1.1',
      '1.9',
      '1.10',
      '2.0',
      '0.1',
      '999999999.999999999',
    ];
    for (const raw of validCases) {
      const vo = PrivacyPolicyVersion.create(raw);
      assert.strictEqual(vo.getValue(), raw);
      assert.strictEqual(vo.toString(), raw);
    }

    const invalidCases = [
      '0.0',
      '01.0',
      '1.01',
      'v1.0',
      '1',
      '1.0.0',
      ' 1.0',
      '1.0 ',
      '1.0\n',
      '1.0\r',
      '\t1.0',
      '١.٠',
      '1000000000.0',
      '1.1000000000',
      '-1.0',
      '1e2.0',
      '',
    ];
    for (const raw of invalidCases) {
      assert.throws(
        () => PrivacyPolicyVersion.create(raw),
        InvalidPrivacyPolicyVersionException,
        `Expected version "${raw}" to be rejected`,
      );
    }

    const v19 = PrivacyPolicyVersion.create('1.9');
    const v110 = PrivacyPolicyVersion.create('1.10');
    const v20 = PrivacyPolicyVersion.create('2.0');
    assert.strictEqual(v110.compare(v19), 1);
    assert.strictEqual(v19.compare(v110), -1);
    assert.strictEqual(v110.compare(PrivacyPolicyVersion.create('1.10')), 0);
    assert.strictEqual(v110.equals(PrivacyPolicyVersion.create('1.10')), true);
    assert.strictEqual(v20.compare(v110), 1);
  });

  it('DM-03: calculates advisory next-version suggestions including minor overflow and full exhaustion', () => {
    assert.strictEqual(PrivacyPolicyVersion.suggestNext(null)?.getValue(), '1.0');
    assert.strictEqual(
      PrivacyPolicyVersion.suggestNext(PrivacyPolicyVersion.create('1.0'))?.getValue(),
      '1.1',
    );
    assert.strictEqual(
      PrivacyPolicyVersion.suggestNext(PrivacyPolicyVersion.create('1.9'))?.getValue(),
      '1.10',
    );
    assert.strictEqual(
      PrivacyPolicyVersion.suggestNext(
        PrivacyPolicyVersion.create('1.999999999'),
      )?.getValue(),
      '2.0',
    );
    assert.strictEqual(
      PrivacyPolicyVersion.suggestNext(
        PrivacyPolicyVersion.create('999999999.999999999'),
      ),
      null,
    );

    assert.strictEqual(
      PrivacyPolicyVersion.suggestNextFromList([])?.getValue(),
      '1.0',
    );
    assert.strictEqual(
      PrivacyPolicyVersion.suggestNextFromList([
        PrivacyPolicyVersion.create('1.2'),
        PrivacyPolicyVersion.create('1.10'),
        PrivacyPolicyVersion.create('1.9'),
      ])?.getValue(),
      '1.11',
    );
  });

  it('DM-01 & DM-04: creates DRAFT with exact defaults, enforces UTF-8 multibyte 256 KiB bound, and clones Dates defensively', () => {
    const mutableCreated = new Date('2026-12-05T10:00:00.000Z');
    const policy = createSampleDraft({ createdAt: mutableCreated });

    // External mutation of input Date must not affect aggregate
    mutableCreated.setUTCFullYear(2000);
    assert.strictEqual(policy.createdAt.toISOString(), '2026-12-05T10:00:00.000Z');
    assert.strictEqual(policy.updatedAt.toISOString(), '2026-12-05T10:00:00.000Z');

    // External mutation of getter Date must not affect aggregate
    const gotCreated = policy.createdAt;
    gotCreated.setUTCFullYear(1999);
    assert.strictEqual(policy.createdAt.toISOString(), '2026-12-05T10:00:00.000Z');

    assert.strictEqual(policy.status, PrivacyPolicyStatus.DRAFT);
    assert.strictEqual(policy.revision, 1);
    assert.strictEqual(policy.updatedById, null);
    assert.strictEqual(policy.publishedById, null);
    assert.strictEqual(policy.publishedAt, null);
    assert.strictEqual(policy.archivedAt, null);

    // Multibyte UTF-8 boundary: 'é' is 2 UTF-8 bytes; '😀' is 4 UTF-8 bytes
    const exactMaxAscii = 'a'.repeat(PRIVACY_POLICY_MAX_CONTENT_UTF8_BYTES);
    assert.doesNotThrow(() => createSampleDraft({ content: exactMaxAscii }));

    const overMaxMultibyte = 'é'.repeat(PRIVACY_POLICY_MAX_CONTENT_UTF8_BYTES / 2) + 'a';
    assert.throws(
      () => createSampleDraft({ content: overMaxMultibyte }),
      InvalidPrivacyPolicyContentException,
    );

    // Invalid title, blank content, uppercase SHA-256
    assert.throws(() => createSampleDraft({ title: '   ' }), InvalidPrivacyPolicyInputException);
    assert.throws(() => createSampleDraft({ content: '   ' }), InvalidPrivacyPolicyContentException);
    assert.throws(
      () => createSampleDraft({ contentSha256: 'A'.repeat(64) }),
      InvalidPrivacyPolicyContentException,
    );
  });

  it('DM-05 & DM-06: updates DRAFT atomically, increments revision, enforces content/digest pairing, and rejects revision overflow', () => {
    const policy = createSampleDraft();

    // Failed update (content without matching contentSha256) must leave aggregate untouched
    assert.throws(
      () =>
        policy.updateDraft({
          title: 'Changed Title',
          content: 'Updated body',
          updatedById: EDITOR_ID,
          updatedAt: UPDATED_AT,
        }),
      InvalidPrivacyPolicyContentException,
    );
    // R03: Digest-only update (without content) must also be rejected and leave state untouched
    assert.throws(
      () =>
        policy.updateDraft({
          title: 'Changed Title',
          contentSha256: UPDATED_SHA256,
          updatedById: EDITOR_ID,
          updatedAt: UPDATED_AT,
        }),
      InvalidPrivacyPolicyContentException,
    );
    // R04: Whitespace-only (tabs/CR/LF/NBSP/Unicode) title or content rejected; multiline Markdown preserved verbatim
    for (const blank of ['\t\r\n', '\u00A0\u2003\u3000', '   \n\t  ']) {
      assert.throws(
        () => createSampleDraft({ title: blank }),
        InvalidPrivacyPolicyInputException,
      );
      assert.throws(
        () => createSampleDraft({ content: blank }),
        InvalidPrivacyPolicyContentException,
      );
    }
    const multilineMd = '  ## Heading\n\n  - Item 1\n  - Item 2\n';
    const mdPolicy = createSampleDraft({ content: multilineMd });
    assert.strictEqual(mdPolicy.content, multilineMd);

    assert.strictEqual(policy.title, 'Recruitment Privacy Policy');
    assert.strictEqual(policy.revision, 1);
    assert.strictEqual(policy.updatedById, null);

    // Valid update
    policy.updateDraft({
      version: '1.1',
      title: 'Updated Policy Title',
      content: '## Updated Body',
      contentSha256: UPDATED_SHA256,
      changeNotes: null,
      updatedById: EDITOR_ID,
      updatedAt: UPDATED_AT,
    });
    assert.strictEqual(policy.version.getValue(), '1.1');
    assert.strictEqual(policy.title, 'Updated Policy Title');
    assert.strictEqual(policy.contentSha256, UPDATED_SHA256);
    assert.strictEqual(policy.changeNotes, null);
    assert.strictEqual(policy.revision, 2);
    assert.strictEqual(policy.updatedById, EDITOR_ID);
    assert.strictEqual(policy.createdById, CREATOR_ID);

    // Revision overflow beyond INT4 max
    const maxedDraft = PrivacyPolicy.rehydrate({
      id: POLICY_ID,
      version: '1.1',
      title: 'Max Revision Draft',
      content: 'Body',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: VALID_SHA256,
      status: PrivacyPolicyStatus.DRAFT,
      changeNotes: null,
      revision: PRIVACY_POLICY_MAX_REVISION,
      createdById: CREATOR_ID,
      updatedById: EDITOR_ID,
      publishedById: null,
      createdAt: CREATED_AT,
      updatedAt: UPDATED_AT,
      publishedAt: null,
      archivedAt: null,
    });
    assert.throws(
      () =>
        maxedDraft.updateDraft({
          title: 'Overflow',
          updatedById: EDITOR_ID,
          updatedAt: UPDATED_AT,
        }),
      InvalidPrivacyPolicyRevisionException,
    );
  });

  it('DM-07..DM-10: enforces DRAFT -> ACTIVE -> ARCHIVED lifecycle, preserves reviewed fields, and blocks invalid transitions', () => {
    const policy = createSampleDraft();
    assert.doesNotThrow(() => policy.assertDraftDeletable());

    // Cannot archive directly from DRAFT
    assert.throws(
      () => policy.archive({ archivedAt: ARCHIVED_AT }),
      InvalidPrivacyPolicyTransitionException,
    );

    // Publish preserves reviewed draft fields & revision
    policy.publish({ publishedById: PUBLISHER_ID, publishedAt: PUBLISHED_AT });
    assert.strictEqual(policy.status, PrivacyPolicyStatus.ACTIVE);
    assert.strictEqual(policy.revision, 1);
    assert.strictEqual(policy.publishedById, PUBLISHER_ID);
    assert.strictEqual(policy.publishedAt?.toISOString(), PUBLISHED_AT.toISOString());
    assert.strictEqual(policy.updatedAt.toISOString(), PUBLISHED_AT.toISOString());
    assert.strictEqual(policy.version.getValue(), '1.0');
    assert.strictEqual(policy.contentSha256, VALID_SHA256);

    // ACTIVE cannot be edited, deleted, or re-published
    assert.throws(
      () =>
        policy.updateDraft({
          title: 'Illegal Edit',
          updatedById: EDITOR_ID,
          updatedAt: ARCHIVED_AT,
        }),
      PublishedPolicyImmutableException,
    );
    assert.throws(
      () => policy.assertDraftDeletable(),
      PublishedPolicyImmutableException,
    );
    assert.throws(
      () => policy.publish({ publishedById: PUBLISHER_ID, publishedAt: ARCHIVED_AT }),
      InvalidPrivacyPolicyTransitionException,
    );

    // Reject archivedAt earlier than publishedAt
    assert.throws(
      () => policy.archive({ archivedAt: new Date('2026-12-05T11:59:59.000Z') }),
      InvalidPrivacyPolicyTimestampException,
    );

    // Valid archive
    policy.archive({ archivedAt: ARCHIVED_AT });
    assert.strictEqual(policy.status, PrivacyPolicyStatus.ARCHIVED);
    assert.strictEqual(policy.archivedAt?.toISOString(), ARCHIVED_AT.toISOString());
    assert.strictEqual(policy.publishedAt?.toISOString(), PUBLISHED_AT.toISOString());

    // ARCHIVED is terminal: no edit, delete, publish (reactivation), or re-archive
    assert.throws(
      () => policy.updateDraft({ title: 'No', updatedById: EDITOR_ID, updatedAt: ARCHIVED_AT }),
      PublishedPolicyImmutableException,
    );
    assert.throws(
      () => policy.assertDraftDeletable(),
      PublishedPolicyImmutableException,
    );
    assert.throws(
      () => policy.publish({ publishedById: PUBLISHER_ID, publishedAt: ARCHIVED_AT }),
      InvalidPrivacyPolicyTransitionException,
    );
    assert.throws(
      () => policy.archive({ archivedAt: ARCHIVED_AT }),
      InvalidPrivacyPolicyTransitionException,
    );
  });

  it('DM-11 & DM-12: rehydrates valid states losslessly, rejects corrupted persisted states, and preserves JobApplication privacyPolicyId compatibility', () => {
    const archived = PrivacyPolicy.rehydrate({
      id: POLICY_ID,
      version: '1.0',
      title: 'Archived Policy',
      content: '## Archived\n\nBody',
      contentFormat: PrivacyPolicyContentFormat.MARKDOWN,
      contentSha256: VALID_SHA256,
      status: PrivacyPolicyStatus.ARCHIVED,
      changeNotes: 'Published then archived',
      revision: 3,
      createdById: CREATOR_ID,
      updatedById: EDITOR_ID,
      publishedById: PUBLISHER_ID,
      createdAt: CREATED_AT,
      updatedAt: ARCHIVED_AT,
      publishedAt: PUBLISHED_AT,
      archivedAt: ARCHIVED_AT,
    });
    assert.strictEqual(archived.revision, 3);
    assert.strictEqual(archived.status, PrivacyPolicyStatus.ARCHIVED);

    // Corrupted DRAFT with publishedAt rejected
    assert.throws(
      () =>
        PrivacyPolicy.rehydrate({
          id: POLICY_ID,
          version: '1.0',
          title: 'Bad Draft',
          content: 'Body',
          contentFormat: 'MARKDOWN',
          contentSha256: VALID_SHA256,
          status: 'DRAFT',
          changeNotes: null,
          revision: 1,
          createdById: CREATOR_ID,
          updatedById: null,
          publishedById: PUBLISHER_ID,
          createdAt: CREATED_AT,
          updatedAt: CREATED_AT,
          publishedAt: PUBLISHED_AT,
          archivedAt: null,
        }),
      InvalidPrivacyPolicyTransitionException,
    );

    // Corrupted status / version / revision rejected
    assert.throws(
      () =>
        PrivacyPolicy.rehydrate({
          id: POLICY_ID,
          version: '1.0',
          title: 'Bad Status',
          content: 'Body',
          contentFormat: 'MARKDOWN',
          contentSha256: VALID_SHA256,
          status: 'DELETED',
          changeNotes: null,
          revision: 1,
          createdById: CREATOR_ID,
          updatedById: null,
          publishedById: null,
          createdAt: CREATED_AT,
          updatedAt: CREATED_AT,
          publishedAt: null,
          archivedAt: null,
        }),
      InvalidPrivacyPolicyTransitionException,
    );

    // JobApplication backward compatibility: optional privacyPolicyId defaults to null and preserves value when passed
    const legacyApp = JobApplication.createPublicSubmission({
      id: '55555555-5555-4555-8555-555555555555',
      applicationNumber: ApplicationNumber.create('MSO-261205-AB12C'),
      candidateId: '66666666-6666-4666-8666-666666666666',
      vacancyId: '77777777-7777-4777-8777-777777777777',
      initialHistoryId: '88888888-8888-4888-8888-888888888888',
      candidateNameSnapshot: 'Budi Santoso',
      privacyConsentAt: CREATED_AT,
      privacyPolicyVersion: '1.0',
      submittedAt: CREATED_AT,
    });
    assert.strictEqual(legacyApp.privacyPolicyId, null);

    const linkedApp = JobApplication.createPublicSubmission({
      id: '55555555-5555-4555-8555-555555555556',
      applicationNumber: ApplicationNumber.create('MSO-261205-AB12D'),
      candidateId: '66666666-6666-4666-8666-666666666666',
      vacancyId: '77777777-7777-4777-8777-777777777777',
      initialHistoryId: '88888888-8888-4888-8888-888888888889',
      candidateNameSnapshot: 'Budi Santoso',
      privacyConsentAt: CREATED_AT,
      privacyPolicyId: POLICY_ID,
      privacyPolicyVersion: '1.0',
      submittedAt: CREATED_AT,
    });
    assert.strictEqual(linkedApp.privacyPolicyId, POLICY_ID);
  });
});
