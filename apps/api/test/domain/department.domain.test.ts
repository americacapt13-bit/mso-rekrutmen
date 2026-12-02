import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  Department,
  DepartmentCode,
  InvalidDepartmentCodeException,
  InvalidDepartmentInputException,
} from '../../src/modules/vacancy/domain';

describe('Stage 4A.3 — Department Domain Layer (R-03 & OQ-4A1-04)', () => {
  describe('DepartmentCode Value Object', () => {
    it('should normalize valid codes and accept 2..20 canonical characters', () => {
      assert.strictEqual(DepartmentCode.create('  eng  ').getValue(), 'ENG');
      assert.strictEqual(
        DepartmentCode.create('hr-ops_01').getValue(),
        'HR-OPS_01',
      );
      assert.strictEqual(DepartmentCode.create('IT').getValue(), 'IT');
      assert.strictEqual(
        DepartmentCode.create('A1234567890123456789').getValue(),
        'A1234567890123456789',
      );
      assert.strictEqual(
        DepartmentCode.create('ENG').equals(DepartmentCode.create('eng')),
        true,
      );
    });

    it('should reject invalid lengths, leading/trailing separators, consecutive separators, and invalid chars', () => {
      // Length < 2 and > 20
      assert.throws(() => DepartmentCode.create(''), InvalidDepartmentCodeException);
      assert.throws(() => DepartmentCode.create('A'), InvalidDepartmentCodeException);
      assert.throws(
        () => DepartmentCode.create('A'.repeat(21)),
        InvalidDepartmentCodeException,
      );

      // Leading / trailing separators
      assert.throws(
        () => DepartmentCode.create('-ENG'),
        InvalidDepartmentCodeException,
      );
      assert.throws(
        () => DepartmentCode.create('ENG-'),
        InvalidDepartmentCodeException,
      );
      assert.throws(
        () => DepartmentCode.create('_ENG'),
        InvalidDepartmentCodeException,
      );
      assert.throws(
        () => DepartmentCode.create('ENG_'),
        InvalidDepartmentCodeException,
      );

      // Consecutive separators
      assert.throws(
        () => DepartmentCode.create('ENG--OPS'),
        InvalidDepartmentCodeException,
      );
      assert.throws(
        () => DepartmentCode.create('ENG__OPS'),
        InvalidDepartmentCodeException,
      );
      assert.throws(
        () => DepartmentCode.create('ENG-_OPS'),
        InvalidDepartmentCodeException,
      );

      // Spaces & illegal characters
      assert.throws(
        () => DepartmentCode.create('ENG OPS'),
        InvalidDepartmentCodeException,
      );
      assert.throws(
        () => DepartmentCode.create('ENG@OPS'),
        InvalidDepartmentCodeException,
      );
    });
  });

  describe('Department Entity', () => {
    it('should validate name, support updateDetails with no-op detection, and idempotent activate/deactivate', () => {
      const t0 = new Date('2026-12-01T00:00:00Z');
      const t1 = new Date('2026-12-01T01:00:00Z');
      const t2 = new Date('2026-12-01T02:00:00Z');
      const t3 = new Date('2026-12-01T03:00:00Z');

      const dept = new Department({
        id: 'dept-1',
        name: '  Engineering  ',
        code: DepartmentCode.create('eng'),
        description: '  Core product engineering  ',
        createdAt: t0,
        updatedAt: t0,
      });

      assert.strictEqual(dept.name, 'Engineering');
      assert.strictEqual(dept.code.getValue(), 'ENG');
      assert.strictEqual(dept.description, 'Core product engineering');
      assert.strictEqual(dept.isActive, true);
      assert.strictEqual('delete' in dept, false);

      // No-op update returns false
      assert.strictEqual(
        dept.updateDetails(
          {
            name: 'Engineering',
            code: DepartmentCode.create('ENG'),
            description: 'Core product engineering',
          },
          t1,
        ),
        false,
      );
      assert.strictEqual(dept.updatedAt.getTime(), t0.getTime());

      // Real update returns true
      assert.strictEqual(
        dept.updateDetails(
          {
            name: 'Platform Engineering',
            code: DepartmentCode.create('PLAT-ENG'),
            description: null,
          },
          t1,
        ),
        true,
      );
      assert.strictEqual(dept.name, 'Platform Engineering');
      assert.strictEqual(dept.code.getValue(), 'PLAT-ENG');
      assert.strictEqual(dept.description, null);
      assert.strictEqual(dept.updatedAt.getTime(), t1.getTime());

      // Idempotent deactivate & activate
      assert.strictEqual(dept.deactivate(t2), true);
      assert.strictEqual(dept.isActive, false);
      assert.strictEqual(dept.deactivate(t3), false);

      assert.strictEqual(dept.activate(t3), true);
      assert.strictEqual(dept.isActive, true);
      assert.strictEqual(dept.activate(t3), false);

      // Invalid name rejected
      assert.throws(
        () =>
          new Department({
            id: 'dept-2',
            name: '   ',
            code: DepartmentCode.create('HR'),
          }),
        InvalidDepartmentInputException,
      );
      assert.throws(
        () =>
          new Department({
            id: 'dept-2',
            name: 'A'.repeat(101),
            code: DepartmentCode.create('HR'),
          }),
        InvalidDepartmentInputException,
      );
    });
  });
});
