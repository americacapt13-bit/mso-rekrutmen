import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  Permission,
  Role,
  RoleAssignmentAggregate,
  RoleAssignmentPolicy,
  PermissionDeniedException,
  SystemRoleModificationException,
  CannotAssignSuperAdminException,
  RoleAssignmentUnauthorizedException,
} from '../../src/modules/access-management/domain';

describe('Access Management Domain Layer', () => {
  const pVacancyRead = Permission.create('vacancy', 'read', 'View vacancies');
  const pVacancyCreate = Permission.create('vacancy', 'create', 'Create vacancy');
  const pAppRead = Permission.create('application', 'read', 'View applications');
  const pAppStatus = Permission.create('application', 'update_status', 'Move application stage');

  describe('Permission Value Object / Entity', () => {
    it('should normalize resource and action to lowercase with dot separator', () => {
      const perm = Permission.create('Vacancy', 'READ');
      assert.strictEqual(perm.key, 'vacancy.read');
      assert.strictEqual(perm.resource, 'vacancy');
      assert.strictEqual(perm.action, 'read');
    });

    it('should reject invalid keys without a dot or with empty segments', () => {
      assert.throws(() => Permission.createFromKey('invalid'));
      assert.throws(() => Permission.createFromKey('vacancy.'));
      assert.throws(() => Permission.createFromKey('.read'));
    });
  });

  describe('Role Entity', () => {
    it('should protect system roles from deactivation', () => {
      const superAdmin = new Role({
        id: 'role-1',
        name: 'Super Admin',
        slug: Role.SUPER_ADMIN_SLUG,
        isSystem: true,
        isActive: true,
      });

      assert.throws(() => superAdmin.deactivate(), SystemRoleModificationException);
    });

    it('should protect system roles from deletion', () => {
      const recruiter = new Role({
        id: 'role-3',
        name: 'Recruiter',
        slug: Role.RECRUITER_SLUG,
        isSystem: true,
        isActive: true,
      });

      assert.throws(() => recruiter.delete(), SystemRoleModificationException);
    });

    it('should protect system roles from renaming or detail update', () => {
      const hrManager = new Role({
        id: 'role-2',
        name: 'HR Manager',
        slug: Role.HR_MANAGER_SLUG,
        isSystem: true,
        isActive: true,
      });

      assert.throws(() => hrManager.updateDetails('New Name'), SystemRoleModificationException);
    });

    it('should allow Super Admin to update permissions on system roles (e.g. UpdateRolePermissions) while preventing stripping Super Admin permissions', () => {
      const hrManager = new Role({
        id: 'role-2',
        name: 'HR Manager',
        slug: Role.HR_MANAGER_SLUG,
        isSystem: true,
        isActive: true,
      });

      hrManager.updatePermissions([pVacancyRead, pAppRead]);
      assert.strictEqual(hrManager.hasPermission('vacancy.read'), true);
      assert.strictEqual(hrManager.hasPermission('application.read'), true);
      assert.strictEqual(hrManager.hasPermission('vacancy.create'), false);

      const superAdmin = new Role({
        id: 'role-1',
        name: 'Super Admin',
        slug: Role.SUPER_ADMIN_SLUG,
        isSystem: true,
        isActive: true,
      });

      assert.throws(() => superAdmin.updatePermissions([]), SystemRoleModificationException);
    });

    it('should allow custom roles to be deactivated, activated, and renamed', () => {
      const customRole = new Role({
        id: 'role-9',
        name: 'Recruitment Coordinator',
        slug: 'recruitment-coordinator',
        isSystem: false,
        isActive: true,
      });

      assert.strictEqual(customRole.isActive, true);
      customRole.deactivate();
      assert.strictEqual(customRole.isActive, false);
      customRole.activate();
      assert.strictEqual(customRole.isActive, true);
      customRole.updateDetails('Senior Coordinator', 'Updated description');
      assert.strictEqual(customRole.name, 'Senior Coordinator');
    });
  });

  describe('RoleAssignmentAggregate & Effective Permissions', () => {
    it('should compute effective permissions union across multiple active roles', () => {
      const role1 = new Role({
        id: 'r1',
        name: 'Role 1',
        slug: 'role-1',
        isSystem: false,
        isActive: true,
        permissions: [pVacancyRead, pAppRead],
      });

      const role2 = new Role({
        id: 'r2',
        name: 'Role 2',
        slug: 'role-2',
        isSystem: false,
        isActive: true,
        permissions: [pAppRead, pVacancyCreate], // pAppRead overlap
      });

      const aggregate = new RoleAssignmentAggregate({
        userId: 'user-1',
        roles: [role1, role2],
      });

      const effective = aggregate.getEffectivePermissions();
      // Should have 3 unique permissions: vacancy.read, application.read, vacancy.create
      assert.strictEqual(effective.length, 3);
      assert.strictEqual(aggregate.hasPermission('vacancy.read'), true);
      assert.strictEqual(aggregate.hasPermission('application.read'), true);
      assert.strictEqual(aggregate.hasPermission('vacancy.create'), true);
    });

    it('should exclude permissions of deactivated roles', () => {
      const roleActive = new Role({
        id: 'r1',
        name: 'Active Role',
        slug: 'role-active',
        isSystem: false,
        isActive: true,
        permissions: [pVacancyRead],
      });

      const roleInactive = new Role({
        id: 'r2',
        name: 'Inactive Role',
        slug: 'role-inactive',
        isSystem: false,
        isActive: false,
        permissions: [pVacancyCreate],
      });

      const aggregate = new RoleAssignmentAggregate({
        userId: 'user-1',
        roles: [roleActive, roleInactive],
      });

      assert.strictEqual(aggregate.hasPermission('vacancy.read'), true);
      assert.strictEqual(aggregate.hasPermission('vacancy.create'), false);
    });

    it('should enforce Default-Deny when permission is missing', () => {
      const role = new Role({
        id: 'r1',
        name: 'Viewer',
        slug: 'viewer',
        isSystem: false,
        isActive: true,
        permissions: [pVacancyRead],
      });

      const aggregate = new RoleAssignmentAggregate({
        userId: 'user-1',
        roles: [role],
      });

      assert.strictEqual(aggregate.hasPermission('application.update_status'), false);
      assert.throws(
        () => aggregate.assertPermission('application.update_status'),
        PermissionDeniedException,
      );
    });
  });

  describe('RoleAssignmentPolicy', () => {
    const superAdminActor = { id: 'sa-1', isSuperAdmin: true, isHRManager: false };
    const hrManagerActor = { id: 'hr-1', isSuperAdmin: false, isHRManager: true };
    const recruiterActor = { id: 'rec-1', isSuperAdmin: false, isHRManager: false };

    it('should allow Super Admin to assign any role, including Super Admin and HR Manager', () => {
      assert.strictEqual(RoleAssignmentPolicy.canAssignRole(superAdminActor, Role.SUPER_ADMIN_SLUG).allowed, true);
      assert.strictEqual(RoleAssignmentPolicy.canAssignRole(superAdminActor, Role.HR_MANAGER_SLUG).allowed, true);
      assert.strictEqual(RoleAssignmentPolicy.canAssignRole(superAdminActor, Role.RECRUITER_SLUG).allowed, true);
      assert.doesNotThrow(() => RoleAssignmentPolicy.assertCanAssignRole(superAdminActor, Role.SUPER_ADMIN_SLUG));
    });

    it('should allow HR Manager to assign Recruiter, Interviewer, and Management roles', () => {
      assert.strictEqual(RoleAssignmentPolicy.canAssignRole(hrManagerActor, Role.RECRUITER_SLUG).allowed, true);
      assert.strictEqual(RoleAssignmentPolicy.canAssignRole(hrManagerActor, Role.INTERVIEWER_SLUG).allowed, true);
      assert.strictEqual(RoleAssignmentPolicy.canAssignRole(hrManagerActor, Role.MANAGEMENT_SLUG).allowed, true);
      assert.doesNotThrow(() => RoleAssignmentPolicy.assertCanAssignRole(hrManagerActor, Role.RECRUITER_SLUG));
    });

    it('should strictly FORBID HR Manager from assigning Super Admin role', () => {
      const check = RoleAssignmentPolicy.canAssignRole(hrManagerActor, Role.SUPER_ADMIN_SLUG);
      assert.strictEqual(check.allowed, false);
      assert.throws(
        () => RoleAssignmentPolicy.assertCanAssignRole(hrManagerActor, Role.SUPER_ADMIN_SLUG),
        CannotAssignSuperAdminException,
      );
    });

    it('should strictly FORBID Recruiter or other staff from assigning any roles', () => {
      const check = RoleAssignmentPolicy.canAssignRole(recruiterActor, Role.INTERVIEWER_SLUG);
      assert.strictEqual(check.allowed, false);
      assert.throws(
        () => RoleAssignmentPolicy.assertCanAssignRole(recruiterActor, Role.INTERVIEWER_SLUG),
        RoleAssignmentUnauthorizedException,
      );
    });
  });
});

