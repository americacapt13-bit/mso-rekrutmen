import { describe, it } from 'node:test';
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';

import {
  ActorContext,
  ApplicationException,
  DocumentNotAccessibleException,
  DuplicateResourceException,
  EntityNotFoundException,
  IdempotencyLockTimeoutException,
  IdempotencyPayloadConflictException,
  IIdGenerator,
  InvalidCredentialsException,
  ITransactionContext,
  IUnitOfWork,
  RoleFilterParams,
  TokenReuseDetectedException,
} from '../../src/application/ports';

const EXPECTED_PORT_FILES = [
  'common/unit-of-work.port.ts',
  'common/actor-context.port.ts',
  'common/pagination.types.ts',
  'common/application.exception.ts',
  'common/index.ts',
  'repositories/identity-access.repositories.ts',
  'repositories/access-management.repositories.ts',
  'repositories/candidate.repositories.ts',
  'repositories/vacancy.repositories.ts',
  'repositories/application.repositories.ts',
  'repositories/interview-evaluation.repositories.ts',
  'repositories/cross-cutting.repositories.ts',
  'repositories/index.ts',
  'services/token.service.port.ts',
  'services/password-hasher.port.ts',
  'services/file-storage.port.ts',
  'services/mailer.service.port.ts',
  'services/antivirus-scanner.port.ts',
  'services/clock.port.ts',
  'services/id-generator.port.ts',
  'services/application-number-generator.port.ts',
  'services/request-fingerprint.port.ts',
  'services/index.ts',
  'repositories/user-credential.repository.port.ts',
  'index.ts',
] as const;

const FORBIDDEN_PACKAGES = [
  '@nestjs/',
  '@prisma/',
  'prisma',
  'express',
  'fastify',
  'pg',
  'typeorm',
  'knex',
  'mysql',
  'mysql2',
  'sqlite3',
  'mongodb',
  'mongoose',
  'redis',
  'ioredis',
  'bullmq',
  'amqplib',
  'kafkajs',
];

const NODE_BUILTINS = [
  'fs',
  'fs/promises',
  'http',
  'https',
  'net',
  'dgram',
  'child_process',
  'cluster',
  'worker_threads',
  'dns',
  'tls',
  'readline',
  'zlib',
  'crypto',
  'path',
  'os',
  'process',
  'v8',
  'vm',
];

describe('Application Layer Core Ports — Stage 1 Foundation Audit & Tests', () => {
  const rootDir = path.resolve(__dirname, '../../../..');
  const portsDir = path.resolve(rootDir, 'apps/api/src/application/ports');
  const infraDir = path.resolve(rootDir, 'apps/api/src/infrastructure');
  const healthDir = path.resolve(rootDir, 'apps/api/src/health');

  function getTsFiles(dir: string): string[] {
    const results: string[] = [];
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        results.push(...getTsFiles(fullPath));
      } else if (entry.isFile() && entry.name.endsWith('.ts')) {
        results.push(fullPath);
      }
    }
    return results;
  }

  const portFiles = getTsFiles(portsDir);

  it('should contain every explicitly required Application Port file (File Completeness Audit)', () => {
    const actualRelFiles = new Set(
      portFiles.map((f) => path.relative(portsDir, f).replace(/\\/g, '/')),
    );

    for (const expectedFile of EXPECTED_PORT_FILES) {
      assert.ok(
        actualRelFiles.has(expectedFile),
        `Missing required Application Port file: ${expectedFile}`,
      );
    }

    assert.strictEqual(
      actualRelFiles.size,
      EXPECTED_PORT_FILES.length,
      `Expected exact count of ${EXPECTED_PORT_FILES.length} port files, but found ${actualRelFiles.size}`,
    );
  });

  it('should have ZERO forbidden imports across all AST dependency forms (including dynamic import, require, ImportTypeNode, ImportEquals) and ZERO Buffer usage', () => {
    const violations: string[] = [];

    for (const filePath of portFiles) {
      const content = fs.readFileSync(filePath, 'utf-8');
      const sourceFile = ts.createSourceFile(
        filePath,
        content,
        ts.ScriptTarget.Latest,
        true,
      );
      const relFile = path.relative(rootDir, filePath).replace(/\\/g, '/');

      function checkSpecifier(specifier: string, line: number) {
        for (const pkg of FORBIDDEN_PACKAGES) {
          if (specifier === pkg || specifier.startsWith(pkg)) {
            violations.push(
              `${relFile}:${line} -> Forbidden package "${specifier}"`,
            );
          }
        }

        const bareNode = specifier.startsWith('node:')
          ? specifier.slice(5)
          : specifier;
        if (specifier.startsWith('node:') || NODE_BUILTINS.includes(bareNode)) {
          violations.push(
            `${relFile}:${line} -> Forbidden Node.js built-in "${specifier}"`,
          );
        }

        if (specifier.startsWith('.')) {
          const resolved = path.resolve(path.dirname(filePath), specifier);
          const normResolved = path.normalize(resolved).toLowerCase();
          if (
            normResolved.startsWith(path.normalize(infraDir).toLowerCase()) ||
            normResolved.startsWith(path.normalize(healthDir).toLowerCase()) ||
            normResolved.includes(`${path.sep}presentation${path.sep}`)
          ) {
            violations.push(
              `${relFile}:${line} -> Import leaks into Infrastructure/Presentation "${specifier}"`,
            );
          }
        }
      }

      function walk(node: ts.Node) {
        const { line } = sourceFile.getLineAndCharacterOfPosition(
          node.getStart(),
        );
        const lineNum = line + 1;

        // 1. ImportDeclaration
        if (
          ts.isImportDeclaration(node) &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          checkSpecifier(node.moduleSpecifier.text, lineNum);
        }

        // 2. ExportDeclaration
        if (
          ts.isExportDeclaration(node) &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          checkSpecifier(node.moduleSpecifier.text, lineNum);
        }

        // 3. ImportTypeNode
        if (ts.isImportTypeNode(node)) {
          if (
            ts.isLiteralTypeNode(node.argument) &&
            ts.isStringLiteral(node.argument.literal)
          ) {
            checkSpecifier(node.argument.literal.text, lineNum);
          } else {
            violations.push(
              `${relFile}:${lineNum} -> Non-literal ImportTypeNode detected`,
            );
          }
        }

        // 4. ImportEqualsDeclaration
        if (
          ts.isImportEqualsDeclaration(node) &&
          ts.isExternalModuleReference(node.moduleReference)
        ) {
          const expr = node.moduleReference.expression;
          if (expr && ts.isStringLiteral(expr)) {
            checkSpecifier(expr.text, lineNum);
          } else {
            violations.push(
              `${relFile}:${lineNum} -> Non-literal ImportEqualsDeclaration detected`,
            );
          }
        }

        // 5. Dynamic import(...) & CommonJS require(...) via CallExpression
        if (ts.isCallExpression(node)) {
          if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
            const arg = node.arguments[0];
            if (arg && ts.isStringLiteral(arg)) {
              checkSpecifier(arg.text, lineNum);
            } else {
              violations.push(
                `${relFile}:${lineNum} -> Dynamic import() with non-literal specifier detected`,
              );
            }
          } else if (
            ts.isIdentifier(node.expression) &&
            node.expression.escapedText === 'require'
          ) {
            const arg = node.arguments[0];
            if (arg && ts.isStringLiteral(arg)) {
              checkSpecifier(arg.text, lineNum);
            } else {
              violations.push(
                `${relFile}:${lineNum} -> CommonJS require() detected`,
              );
            }
          }
        }

        // 6. Node.js Buffer type reference
        if (
          ts.isTypeReferenceNode(node) &&
          ts.isIdentifier(node.typeName) &&
          node.typeName.text === 'Buffer'
        ) {
          violations.push(
            `${relFile}:${lineNum} -> Forbidden Node.js Buffer type usage; use Uint8Array instead`,
          );
        }

        ts.forEachChild(node, walk);
      }

      walk(sourceFile);
    }

    assert.strictEqual(
      violations.length,
      0,
      `Found dependency or Buffer violations:\n${violations.join('\n')}`,
    );
  });

  it('should have ZERO circular dependencies among Application Port files', () => {
    const graph = new Map<string, string[]>();

    function resolveTarget(fromFile: string, specifier: string): string | null {
      if (!specifier.startsWith('.')) return null;
      const candidate = path.resolve(path.dirname(fromFile), specifier);
      if (fs.existsSync(candidate + '.ts'))
        return path.normalize(candidate + '.ts');
      if (fs.existsSync(path.join(candidate, 'index.ts'))) {
        return path.normalize(path.join(candidate, 'index.ts'));
      }
      return null;
    }

    for (const filePath of portFiles) {
      const normPath = path.normalize(filePath);
      const deps: string[] = [];
      const content = fs.readFileSync(filePath, 'utf-8');
      const sourceFile = ts.createSourceFile(
        filePath,
        content,
        ts.ScriptTarget.Latest,
        true,
      );

      function walk(node: ts.Node) {
        if (
          (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          const target = resolveTarget(filePath, node.moduleSpecifier.text);
          if (target && target.startsWith(path.normalize(portsDir))) {
            deps.push(target);
          }
        }
        ts.forEachChild(node, walk);
      }

      walk(sourceFile);
      graph.set(normPath, deps);
    }

    const visited = new Set<string>();
    const stack = new Set<string>();
    const cycles: string[] = [];

    function dfs(node: string, trail: string[]) {
      visited.add(node);
      stack.add(node);

      for (const dep of graph.get(node) ?? []) {
        if (stack.has(dep)) {
          cycles.push(
            [...trail, dep]
              .map((p) => path.relative(portsDir, p))
              .join(' -> '),
          );
        } else if (!visited.has(dep)) {
          dfs(dep, [...trail, dep]);
        }
      }

      stack.delete(node);
    }

    for (const node of graph.keys()) {
      if (!visited.has(node)) {
        dfs(node, [node]);
      }
    }

    assert.strictEqual(
      cycles.length,
      0,
      `Circular dependencies detected:\n${cycles.join('\n')}`,
    );
  });

  describe('ApplicationException Hierarchy', () => {
    it('should instantiate application exceptions with correct codes and prototype chain', () => {
      const notFound = new EntityNotFoundException('JobVacancy', 'vac-1');
      assert.ok(notFound instanceof ApplicationException);
      assert.ok(notFound instanceof Error);
      assert.strictEqual(notFound.code, 'RESOURCE_NOT_FOUND');

      const invalidCreds = new InvalidCredentialsException();
      assert.strictEqual(invalidCreds.code, 'INVALID_CREDENTIALS');

      const reuse = new TokenReuseDetectedException();
      assert.strictEqual(reuse.code, 'TOKEN_REUSE_DETECTED');

      const conflict = new IdempotencyPayloadConflictException();
      assert.strictEqual(conflict.code, 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH');

      const timeout = new IdempotencyLockTimeoutException();
      assert.strictEqual(timeout.code, 'IDEMPOTENCY_LOCK_TIMEOUT');

      const docErr = new DocumentNotAccessibleException();
      assert.strictEqual(docErr.code, 'DOCUMENT_NOT_ACCESSIBLE');

      const dupErr = new DuplicateResourceException(
        'DUPLICATE_EMAIL',
        'Email exists',
      );
      assert.strictEqual(dupErr.code, 'DUPLICATE_EMAIL');
    });
  });

  describe('Unit of Work Abstraction (Fake Implementation with Staging & Commit/Rollback State)', () => {
    interface FakeTxContext extends ITransactionContext {
      readonly stagingStore: Map<string, string>;
    }

    class FakeUnitOfWork implements IUnitOfWork {
      public readonly committedStore = new Map<string, string>();
      public readonly acquiredLocks: Array<{
        key1: number;
        key2: number;
        txId: string;
      }> = [];
      public activeStagingStore: Map<string, string> | null = null;
      public rolledBackCount = 0;
      private txCounter = 0;

      async execute<T>(work: (tx: ITransactionContext) => Promise<T>): Promise<T> {
        this.txCounter += 1;
        // Initialize isolated staging state as a snapshot of committed state
        const stagingStore = new Map(this.committedStore);
        this.activeStagingStore = stagingStore;

        const tx: FakeTxContext = {
          transactionId: `fake-tx-${this.txCounter}`,
          stagingStore,
        };

        try {
          const result = await work(tx);
          // Commit: atomically apply staging state to committed state
          this.committedStore.clear();
          for (const [k, v] of stagingStore.entries()) {
            this.committedStore.set(k, v);
          }
          this.activeStagingStore = null;
          return result;
        } catch (err) {
          // Rollback: discard staging state, leaving committedStore untouched
          stagingStore.clear();
          this.activeStagingStore = null;
          this.rolledBackCount += 1;
          throw err;
        }
      }

      async acquireAdvisoryLock(
        key1: number,
        key2: number,
        tx: ITransactionContext,
      ): Promise<void> {
        this.acquiredLocks.push({ key1, key2, txId: tx.transactionId });
      }

      public write(key: string, value: string, tx: ITransactionContext): void {
        const fakeTx = tx as FakeTxContext;
        assert.ok(fakeTx.stagingStore, 'Write must occur inside active transaction');
        fakeTx.stagingStore.set(key, value);
      }

      public read(key: string, tx?: ITransactionContext): string | undefined {
        if (tx) {
          return (tx as FakeTxContext).stagingStore.get(key);
        }
        return this.committedStore.get(key);
      }
    }

    it('should commit staging state changes to committedStore and pass opaque ITransactionContext', async () => {
      const uow = new FakeUnitOfWork();

      const result = await uow.execute(async (tx) => {
        await uow.acquireAdvisoryLock(101, 202, tx);
        uow.write('app:1', 'SUBMITTED', tx);
        uow.write('cand:1', 'candidate@example.com', tx);

        // Before commit, committedStore must NOT yet contain uncommitted writes
        assert.strictEqual(uow.read('app:1'), undefined);
        assert.strictEqual(uow.read('app:1', tx), 'SUBMITTED');

        return { ok: true, txId: tx.transactionId };
      });

      assert.strictEqual(result.ok, true);
      assert.strictEqual(result.txId, 'fake-tx-1');
      assert.strictEqual(uow.rolledBackCount, 0);
      assert.strictEqual(uow.activeStagingStore, null);

      // After commit, committedStore must genuinely persist staging changes
      assert.strictEqual(uow.read('app:1'), 'SUBMITTED');
      assert.strictEqual(uow.read('cand:1'), 'candidate@example.com');
      assert.deepStrictEqual(uow.acquiredLocks, [
        { key1: 101, key2: 202, txId: 'fake-tx-1' },
      ]);
    });

    it('should discard staging state on rollback and leave committedStore completely unchanged', async () => {
      const uow = new FakeUnitOfWork();

      // Seed initial committed state
      await uow.execute(async (tx) => {
        uow.write('vacancy:1', 'PUBLISHED', tx);
      });
      assert.strictEqual(uow.read('vacancy:1'), 'PUBLISHED');

      await assert.rejects(
        async () => {
          await uow.execute(async (tx) => {
            uow.write('vacancy:1', 'CLOSED', tx);
            uow.write('app:99', 'SHOULD_NOT_PERSIST', tx);

            assert.strictEqual(uow.read('vacancy:1', tx), 'CLOSED');
            throw new IdempotencyPayloadConflictException();
          });
        },
        (err: unknown) => err instanceof IdempotencyPayloadConflictException,
      );

      // Staging state discarded; committedStore retains pre-transaction values
      assert.strictEqual(uow.rolledBackCount, 1);
      assert.strictEqual(uow.activeStagingStore, null);
      assert.strictEqual(uow.read('vacancy:1'), 'PUBLISHED');
      assert.strictEqual(uow.read('app:99'), undefined);
    });

    it('should enforce ActorContext contract structure cleanly', () => {
      const actor: ActorContext = {
        userId: 'user-123',
        sessionId: 'sess-456',
        activeRoles: ['hr-manager'],
        effectivePermissions: ['applications.update_stage'],
      };

      assert.strictEqual(actor.userId, 'user-123');
      assert.strictEqual(actor.sessionId, 'sess-456');
      assert.deepStrictEqual(actor.activeRoles, ['hr-manager']);
    });

    it('should enforce shared IIdGenerator and RoleFilterParams contracts (Stage 2.2 Stage 0)', () => {
      const idGen: IIdGenerator = {
        generateUuid: () => '00000000-0000-4000-8000-000000000001',
      };
      const filter: RoleFilterParams = {
        skip: 0,
        take: 20,
        includeInactive: false,
        isSystem: false,
        search: 'recruiter',
        excludeSlugs: ['super-admin'],
      };

      assert.strictEqual(
        idGen.generateUuid(),
        '00000000-0000-4000-8000-000000000001',
      );
      assert.deepStrictEqual(filter.excludeSlugs, ['super-admin']);
    });
  });
});
