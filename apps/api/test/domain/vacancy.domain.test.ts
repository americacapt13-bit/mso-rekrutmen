import { describe, it } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { VacancyStatuses } from '@repo/shared-types';
import {
  EMPLOYMENT_TYPES,
  InvalidDateRangeException,
  InvalidVacancyInputException,
  InvalidVacancyTransitionException,
  JobVacancy,
  VacancyAlreadyClosedException,
  VacancyLifecyclePolicy,
  VacancyNotOpenForApplicationException,
  VacancySlug,
  type JobVacancyProps,
} from '../../src/modules/vacancy/domain';

function makeDraftProps(overrides: Partial<JobVacancyProps> = {}): JobVacancyProps {
  return {
    id: 'vac-1',
    departmentId: 'dept-1',
    title: 'Senior Backend Engineer',
    slug: VacancySlug.create('senior-backend-engineer'),
    description: 'Build reliable backend APIs for RMS.',
    requirements: '3+ years TypeScript, NestJS, PostgreSQL.',
    employmentType: 'FULL_TIME',
    workLocation: 'Jakarta (Hybrid)',
    quota: 2,
    status: 'DRAFT',
    createdById: 'usr-1',
    ...overrides,
  };
}

describe('Stage 4A.3 — Vacancy Domain Layer, Shared Types & Migration Static Verification', () => {
  describe('VacancySlug Value Object', () => {
    it('should validate and normalize slug', () => {
      const slug = VacancySlug.create('  Frontend-Lead  ');
      assert.strictEqual(slug.getValue(), 'frontend-lead');
    });

    it('should generate valid slug from title', () => {
      const slug = VacancySlug.fromTitle(
        'Senior Fullstack Engineer (Node.js & React)',
        '2026',
      );
      assert.ok(slug.getValue().startsWith('senior-fullstack-engineer'));
      assert.ok(slug.getValue().endsWith('2026'));
    });

    it('should reject invalid slug formats', () => {
      assert.throws(() => VacancySlug.create('ab'));
      assert.throws(() => VacancySlug.create('invalid_slug_with_underscores'));
      assert.throws(() => VacancySlug.create('-leading-hyphen'));
    });
  });

  describe('VacancyLifecyclePolicy Strict One-Way State Machine (OQ-4A1-01 & OQ-4A2-04)', () => {
    it('should allow only DRAFT -> PUBLISHED -> CLOSED -> ARCHIVED', () => {
      assert.strictEqual(
        VacancyLifecyclePolicy.isTransitionAllowed('DRAFT', 'PUBLISHED'),
        true,
      );
      assert.strictEqual(
        VacancyLifecyclePolicy.isTransitionAllowed('PUBLISHED', 'CLOSED'),
        true,
      );
      assert.strictEqual(
        VacancyLifecyclePolicy.isTransitionAllowed('CLOSED', 'ARCHIVED'),
        true,
      );
      assert.doesNotThrow(() =>
        VacancyLifecyclePolicy.assertCanTransition('vac-1', 'DRAFT', 'PUBLISHED'),
      );
      assert.doesNotThrow(() =>
        VacancyLifecyclePolicy.assertCanTransition('vac-1', 'PUBLISHED', 'CLOSED'),
      );
      assert.doesNotThrow(() =>
        VacancyLifecyclePolicy.assertCanTransition('vac-1', 'CLOSED', 'ARCHIVED'),
      );
    });

    it('should STRICTLY FORBID PUBLISHED -> DRAFT (no unpublish) and PUBLISHED -> PUBLISHED (OQ-4A2-04)', () => {
      assert.strictEqual(
        VacancyLifecyclePolicy.isTransitionAllowed('PUBLISHED', 'DRAFT'),
        false,
      );
      assert.strictEqual(
        VacancyLifecyclePolicy.isTransitionAllowed('PUBLISHED', 'PUBLISHED'),
        false,
      );

      assert.throws(
        () =>
          VacancyLifecyclePolicy.assertCanTransition('vac-1', 'PUBLISHED', 'DRAFT'),
        InvalidVacancyTransitionException,
      );
      assert.throws(
        () =>
          VacancyLifecyclePolicy.assertCanTransition(
            'vac-1',
            'PUBLISHED',
            'PUBLISHED',
          ),
        InvalidVacancyTransitionException,
      );
    });

    it('should STRICTLY FORBID reopening or re-closing CLOSED vacancy', () => {
      assert.strictEqual(
        VacancyLifecyclePolicy.isTransitionAllowed('CLOSED', 'PUBLISHED'),
        false,
      );
      assert.strictEqual(
        VacancyLifecyclePolicy.isTransitionAllowed('CLOSED', 'DRAFT'),
        false,
      );
      assert.strictEqual(
        VacancyLifecyclePolicy.isTransitionAllowed('CLOSED', 'CLOSED'),
        false,
      );

      assert.throws(
        () =>
          VacancyLifecyclePolicy.assertCanTransition('vac-1', 'CLOSED', 'PUBLISHED'),
        VacancyAlreadyClosedException,
      );
      assert.throws(
        () =>
          VacancyLifecyclePolicy.assertCanTransition('vac-1', 'CLOSED', 'DRAFT'),
        VacancyAlreadyClosedException,
      );
      assert.throws(
        () =>
          VacancyLifecyclePolicy.assertCanTransition('vac-1', 'CLOSED', 'CLOSED'),
        VacancyAlreadyClosedException,
      );
    });

    it('should prevent all transitions from ARCHIVED and invalid skips from DRAFT', () => {
      assert.throws(
        () =>
          VacancyLifecyclePolicy.assertCanTransition(
            'vac-1',
            'ARCHIVED',
            'PUBLISHED',
          ),
        InvalidVacancyTransitionException,
      );
      assert.throws(
        () =>
          VacancyLifecyclePolicy.assertCanTransition(
            'vac-1',
            'ARCHIVED',
            'ARCHIVED',
          ),
        InvalidVacancyTransitionException,
      );
      assert.throws(
        () =>
          VacancyLifecyclePolicy.assertCanTransition('vac-1', 'DRAFT', 'CLOSED'),
        InvalidVacancyTransitionException,
      );
      assert.throws(
        () =>
          VacancyLifecyclePolicy.assertCanTransition('vac-1', 'DRAFT', 'ARCHIVED'),
        InvalidVacancyTransitionException,
      );
    });
  });

  describe('JobVacancy Constructor Invariants (OQ-4A1-03 & R-01)', () => {
    it('should validate required fields, employmentType, quota, date range, and closure consistency', () => {
      assert.deepStrictEqual(EMPLOYMENT_TYPES, [
        'FULL_TIME',
        'PART_TIME',
        'CONTRACT',
        'INTERNSHIP',
      ]);

      // Valid draft with null quota
      const valid = new JobVacancy(makeDraftProps({ quota: null }));
      assert.strictEqual(valid.quota, null);
      assert.strictEqual(valid.employmentType, 'FULL_TIME');
      assert.strictEqual(valid.workLocation, 'Jakarta (Hybrid)');

      // Empty requirements rejected
      assert.throws(
        () => new JobVacancy(makeDraftProps({ requirements: '   ' })),
        InvalidVacancyInputException,
      );
      // Empty workLocation rejected
      assert.throws(
        () => new JobVacancy(makeDraftProps({ workLocation: '' })),
        InvalidVacancyInputException,
      );
      // Invalid quota (0, negative, float) rejected
      assert.throws(
        () => new JobVacancy(makeDraftProps({ quota: 0 })),
        InvalidVacancyInputException,
      );
      assert.throws(
        () => new JobVacancy(makeDraftProps({ quota: -3 })),
        InvalidVacancyInputException,
      );
      assert.throws(
        () => new JobVacancy(makeDraftProps({ quota: 1.5 })),
        InvalidVacancyInputException,
      );
      // Invalid employmentType rejected
      assert.throws(
        () =>
          new JobVacancy(
            makeDraftProps({
              employmentType: 'FREELANCE' as JobVacancyProps['employmentType'],
            }),
          ),
        InvalidVacancyInputException,
      );
      // closingAt <= publishedAt rejected
      const t1 = new Date('2026-12-10T00:00:00Z');
      assert.throws(
        () =>
          new JobVacancy(
            makeDraftProps({
              status: 'PUBLISHED',
              publishedAt: t1,
              closingAt: t1,
            }),
          ),
        InvalidDateRangeException,
      );
      // R-01: DRAFT/PUBLISHED must NOT have closedAt or closedById
      assert.throws(
        () =>
          new JobVacancy(
            makeDraftProps({
              status: 'DRAFT',
              closedAt: t1,
              closedById: 'usr-closer',
            }),
          ),
        InvalidVacancyInputException,
      );
      // R-01: CLOSED/ARCHIVED MUST have both closedAt and closedById
      assert.throws(
        () =>
          new JobVacancy(
            makeDraftProps({
              status: 'CLOSED',
              closedAt: t1,
              closedById: null,
            }),
          ),
        InvalidVacancyInputException,
      );
      assert.throws(
        () =>
          new JobVacancy(
            makeDraftProps({
              status: 'ARCHIVED',
              closedAt: null,
              closedById: 'usr-closer',
            }),
          ),
        InvalidVacancyInputException,
      );
    });
  });

  describe('JobVacancy Lifecycle, Edit PUBLISHED Rules (OQ-4A2-03, OQ-4A2-04, PO-EDIT-PUB)', () => {
    it('should execute one-way lifecycle, reject re-publish without mutating timestamps, and enforce edit rules per status', () => {
      const tCreate = new Date('2026-12-01T08:00:00Z');
      const tEditDraft = new Date('2026-12-01T09:00:00Z');
      const tPublish = new Date('2026-12-01T10:00:00Z');
      const tRepublish = new Date('2026-12-01T10:30:00Z');
      const tEditPublished = new Date('2026-12-01T11:00:00Z');
      const tClose = new Date('2026-12-02T10:00:00Z');
      const tArchive = new Date('2026-12-03T10:00:00Z');

      const vacancy = new JobVacancy(
        makeDraftProps({ createdAt: tCreate, updatedAt: tCreate }),
      );
      assert.strictEqual('unpublish' in vacancy, false);

      // 1. DRAFT can be edited including slug
      vacancy.updateDetails(
        {
          title: 'Staff Backend Engineer',
          slug: VacancySlug.create('staff-backend-engineer'),
          quota: 3,
        },
        tEditDraft,
      );
      assert.strictEqual(vacancy.title, 'Staff Backend Engineer');
      assert.strictEqual(vacancy.slug.getValue(), 'staff-backend-engineer');
      assert.strictEqual(vacancy.quota, 3);

      // 2. DRAFT -> PUBLISHED
      vacancy.publish(tPublish);
      assert.strictEqual(vacancy.isPublished(), true);
      assert.strictEqual(vacancy.publishedAt?.getTime(), tPublish.getTime());
      assert.strictEqual(vacancy.updatedAt.getTime(), tPublish.getTime());

      // 3. Re-publish on PUBLISHED is rejected without mutating publishedAt/updatedAt (OQ-4A2-04)
      assert.throws(
        () => vacancy.publish(tRepublish),
        InvalidVacancyTransitionException,
      );
      assert.strictEqual(vacancy.publishedAt?.getTime(), tPublish.getTime());
      assert.strictEqual(vacancy.updatedAt.getTime(), tPublish.getTime());

      // 4. PUBLISHED rejects slug change (OQ-4A2-03)
      assert.throws(
        () =>
          vacancy.updateDetails(
            { slug: VacancySlug.create('new-slug-forbidden') },
            tEditPublished,
          ),
        InvalidVacancyTransitionException,
      );
      assert.strictEqual(vacancy.slug.getValue(), 'staff-backend-engineer');

      // 5. PUBLISHED allows editing other fields, preserves status & publishedAt (PO-EDIT-PUB)
      vacancy.updateDetails(
        {
          title: 'Principal Backend Engineer',
          description: 'Updated public description',
          requirements: '5+ years distributed systems',
          workLocation: 'Bandung (Remote)',
          employmentType: 'CONTRACT',
          quota: 5,
          departmentId: 'dept-2',
          closingAt: new Date('2026-12-31T00:00:00Z'),
        },
        tEditPublished,
      );
      assert.strictEqual(vacancy.status, 'PUBLISHED');
      assert.strictEqual(vacancy.publishedAt?.getTime(), tPublish.getTime());
      assert.strictEqual(vacancy.slug.getValue(), 'staff-backend-engineer');
      assert.strictEqual(vacancy.title, 'Principal Backend Engineer');
      assert.strictEqual(vacancy.departmentId, 'dept-2');
      assert.strictEqual(vacancy.updatedAt.getTime(), tEditPublished.getTime());

      // 6. PUBLISHED -> CLOSED requires non-empty closedById (R-01)
      assert.throws(
        () => vacancy.close('   ', tClose),
        InvalidVacancyInputException,
      );
      vacancy.close('usr-closer', tClose);
      assert.strictEqual(vacancy.isClosed(), true);
      assert.strictEqual(vacancy.closedAt?.getTime(), tClose.getTime());
      assert.strictEqual(vacancy.closedById, 'usr-closer');

      // 7. CLOSED cannot be edited or reopened
      assert.throws(
        () => vacancy.updateDetails({ title: 'Should Fail' }),
        VacancyAlreadyClosedException,
      );
      assert.throws(() => vacancy.publish(), VacancyAlreadyClosedException);

      // 8. CLOSED -> ARCHIVED preserves closedAt & closedById, and is read-only
      vacancy.archive(tArchive);
      assert.strictEqual(vacancy.isArchived(), true);
      assert.strictEqual(vacancy.closedAt?.getTime(), tClose.getTime());
      assert.strictEqual(vacancy.closedById, 'usr-closer');
      assert.throws(
        () => vacancy.updateDetails({ title: 'Should Fail' }),
        InvalidVacancyTransitionException,
      );
      assert.throws(
        () => vacancy.publish(),
        InvalidVacancyTransitionException,
      );
    });

    it('should evaluate exclusive deadline and future publishedAt correctly', () => {
      const past = new Date('2026-11-01T00:00:00Z');
      const exactDeadline = new Date('2026-11-10T12:00:00.000Z');
      const beforeDeadline = new Date('2026-11-10T11:59:59.999Z');
      const afterDeadline = new Date('2026-11-10T12:00:00.001Z');

      const vacancy = new JobVacancy(
        makeDraftProps({
          status: 'PUBLISHED',
          publishedAt: past,
          closingAt: exactDeadline,
        }),
      );

      assert.strictEqual(vacancy.isOpenForApplication(beforeDeadline), true);
      assert.doesNotThrow(() => vacancy.assertOpenForApplication(beforeDeadline));

      assert.strictEqual(vacancy.isOpenForApplication(exactDeadline), false);
      assert.throws(
        () => vacancy.assertOpenForApplication(exactDeadline),
        VacancyNotOpenForApplicationException,
      );

      assert.strictEqual(vacancy.isOpenForApplication(afterDeadline), false);
      assert.throws(
        () => vacancy.assertOpenForApplication(afterDeadline),
        VacancyNotOpenForApplicationException,
      );

      // Future publishedAt -> not open
      const futureVacancy = new JobVacancy(
        makeDraftProps({
          status: 'PUBLISHED',
          publishedAt: afterDeadline,
          closingAt: null,
        }),
      );
      assert.strictEqual(
        futureVacancy.isOpenForApplication(beforeDeadline),
        false,
      );
    });

    it('should reject invalid closedAt Date on close() without mutating entity state, and allow valid close()', () => {
      const tPublished = new Date('2026-12-01T10:00:00Z');
      const tValidClose = new Date('2026-12-02T15:30:00Z');

      const vacancy = new JobVacancy(
        makeDraftProps({
          status: 'PUBLISHED',
          publishedAt: tPublished,
          updatedAt: tPublished,
        }),
      );

      // Test A — Invalid date rejected
      assert.throws(
        () => vacancy.close('usr-closer', new Date('invalid')),
        InvalidDateRangeException,
      );

      // Test B — State remains completely unchanged after failed close()
      assert.strictEqual(vacancy.status, 'PUBLISHED');
      assert.strictEqual(vacancy.closedAt, null);
      assert.strictEqual(vacancy.closedById, null);
      assert.strictEqual(vacancy.updatedAt.getTime(), tPublished.getTime());

      // Test C — Valid close still works
      vacancy.close('usr-closer', tValidClose);
      assert.strictEqual(vacancy.status, 'CLOSED');
      assert.strictEqual(vacancy.closedAt?.getTime(), tValidClose.getTime());
      assert.strictEqual(vacancy.closedById, 'usr-closer');
      assert.strictEqual(vacancy.updatedAt.getTime(), tValidClose.getTime());
    });
  });

  describe('Shared Types & Forward Migration Static Validation (OQ-4A1-02, OQ-4A1-06, F-01..F-03)', () => {
    it('should expose only canonical 4 VacancyStatuses in @repo/shared-types', () => {
      assert.deepStrictEqual(VacancyStatuses, [
        'DRAFT',
        'PUBLISHED',
        'CLOSED',
        'ARCHIVED',
      ]);
      assert.strictEqual(
        (VacancyStatuses as readonly string[]).includes('OPEN'),
        false,
      );
      assert.strictEqual(
        (VacancyStatuses as readonly string[]).includes('PAUSED'),
        false,
      );
    });

    it('should verify Stage 4A.3 forward migration SQL order, explicit transaction, and safety gates', () => {
      const migrationPath = resolve(
        process.cwd(),
        'prisma/migrations/20261202101500_align_vacancies_and_departments_constraints/migration.sql',
      );
      const sql = readFileSync(migrationPath, 'utf8');

      // Explicit BEGIN ... COMMIT (F-03)
      const beginIdx = sql.indexOf('BEGIN;');
      const deptCodePreIdx = sql.indexOf('PREFLIGHT FAILED (R-03)');
      const dropOldStatusIdx = sql.indexOf(
        'DROP CONSTRAINT IF EXISTS "chk_job_vacancies_status"',
      );
      const canonicalCheckIdx = sql.indexOf(
        'CANONICAL STATUS VALIDATION FAILED (F-02)',
      );
      const addColumnsIdx = sql.indexOf('ADD COLUMN "closed_at" TIMESTAMPTZ(6)');
      const finalCheckIdx = sql.indexOf('POST-COLUMN VALIDATION FAILED (F-01)');
      const addStatusCheckIdx = sql.indexOf(
        'ADD CONSTRAINT "chk_job_vacancies_status"',
      );
      const addClosureCheckIdx = sql.indexOf(
        'ADD CONSTRAINT "chk_job_vacancies_closure_consistency"',
      );
      const addDeptCodeCheckIdx = sql.indexOf(
        'ADD CONSTRAINT "chk_departments_code_format"',
      );
      const commitIdx = sql.indexOf('COMMIT;');

      assert.ok(beginIdx >= 0);
      assert.ok(deptCodePreIdx > beginIdx);
      assert.ok(dropOldStatusIdx > deptCodePreIdx);
      assert.ok(canonicalCheckIdx > dropOldStatusIdx);
      assert.ok(addColumnsIdx > canonicalCheckIdx);
      assert.ok(finalCheckIdx > addColumnsIdx);
      assert.ok(addStatusCheckIdx > finalCheckIdx);
      assert.ok(addClosureCheckIdx > addStatusCheckIdx);
      assert.ok(addDeptCodeCheckIdx > addClosureCheckIdx);
      assert.ok(commitIdx > addDeptCodeCheckIdx);

      // Zero executable UPDATE statements or synthetic timestamps (F-01 & F-02)
      const executableSql = sql.replace(/--.*$/gm, '');
      assert.strictEqual(/\bUPDATE\s+"job_vacancies"/i.test(executableSql), false);
      assert.strictEqual(/\bNOW\s*\(\)/i.test(executableSql), false);
      assert.strictEqual(/\bCURRENT_TIMESTAMP\b/i.test(executableSql), false);
    });
  });
});
