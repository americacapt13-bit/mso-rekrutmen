import { describe, it } from 'node:test';
import assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';

// Forbidden framework and infrastructure dependency specifiers
const FORBIDDEN_PACKAGES = [
  '@nestjs/',
  'express',
  'fastify',
  '@prisma/',
  'prisma',
  'pg',
  'typeorm',
  'knex',
  'mysql',
  'mysql2',
  'sqlite3',
  'redis',
  'ioredis',
  'bullmq',
  'amqplib',
  'kafkajs',
  'axios',
  'supertest',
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

export interface AstImportRecord {
  sourceFile: string;
  line: number;
  kind:
    | 'import'
    | 'import-type'
    | 'export-from'
    | 'dynamic-import'
    | 'require'
    | 'import-type-node'
    | 'import-equals';
  specifier: string;
  resolvedPath: string;
  isWithinDomain: boolean;
  violations: string[];
}

export function isPathInsideDomain(
  resolvedPath: string,
  commonDomainDir: string,
  modulesDir: string
): boolean {
  const norm = path.normalize(resolvedPath).toLowerCase();
  const commonNorm = path.normalize(commonDomainDir).toLowerCase();
  const modulesNorm = path.normalize(modulesDir).toLowerCase();

  if (norm.startsWith(commonNorm)) {
    return true;
  }

  if (norm.startsWith(modulesNorm)) {
    return norm.includes(path.sep + 'domain' + path.sep) || norm.endsWith(path.sep + 'domain');
  }

  return false;
}

export function auditSourceFileAst(
  filePath: string,
  content: string,
  rootDir: string,
  commonDomainDir: string,
  modulesDir: string
): { inspectedNodes: AstImportRecord[]; violations: AstImportRecord[] } {
  const inspectedNodes: AstImportRecord[] = [];
  const violations: AstImportRecord[] = [];

  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true
  );
  const relativeSource = path.relative(rootDir, filePath).replace(/\\/g, '/');

  function inspectSpecifier(
    specifier: string,
    kind: AstImportRecord['kind'],
    node: ts.Node
  ) {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart());
    const lineNumber = line + 1;
    const nodeViolations: string[] = [];

    // 1. Check against forbidden external packages
    for (const pkg of FORBIDDEN_PACKAGES) {
      if (specifier === pkg || specifier.startsWith(pkg)) {
        nodeViolations.push(`Forbidden external package: "${specifier}" matches "${pkg}"`);
      }
    }

    // 2. Check against Node.js built-ins
    const bareNode = specifier.startsWith('node:') ? specifier.slice(5) : specifier;
    if (specifier.startsWith('node:') || NODE_BUILTINS.includes(bareNode)) {
      nodeViolations.push(`Forbidden Node.js built-in module: "${specifier}"`);
    }

    // 3. Check relative resolution and verify it stays STRICTLY within Domain Layer
    let resolvedPath = '';
    let isWithinDomain = true;

    if (specifier.startsWith('.')) {
      const dir = path.dirname(filePath);
      const absTarget = path.resolve(dir, specifier);
      resolvedPath = absTarget;

      let targetActual = absTarget;
      if (fs.existsSync(absTarget + '.ts')) {
        targetActual = absTarget + '.ts';
      } else if (fs.existsSync(path.join(absTarget, 'index.ts'))) {
        targetActual = path.join(absTarget, 'index.ts');
      }

      if (!isPathInsideDomain(targetActual, commonDomainDir, modulesDir)) {
        isWithinDomain = false;
        nodeViolations.push(
          `Relative import breaches Domain boundary: "${specifier}" resolves outside Domain Layer to "${path.relative(rootDir, targetActual).replace(/\\/g, '/')}"`
        );
      }
    } else {
      isWithinDomain = false;
      nodeViolations.push(`Non-relative external import in Domain Layer: "${specifier}"`);
    }

    const record: AstImportRecord = {
      sourceFile: relativeSource,
      line: lineNumber,
      kind,
      specifier,
      resolvedPath: resolvedPath ? path.relative(rootDir, resolvedPath).replace(/\\/g, '/') : specifier,
      isWithinDomain,
      violations: nodeViolations,
    };

    inspectedNodes.push(record);
    if (nodeViolations.length > 0) {
      violations.push(record);
    }
  }

  function walk(node: ts.Node) {
    // A. Static imports: `import ... from '...'` & `import type ... from '...'`
    if (ts.isImportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const isTypeOnly = Boolean(node.importClause?.isTypeOnly);
        inspectSpecifier(
          node.moduleSpecifier.text,
          isTypeOnly ? 'import-type' : 'import',
          node
        );
      }
    }

    // B. Static exports: `export ... from '...'`
    if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        inspectSpecifier(node.moduleSpecifier.text, 'export-from', node);
      }
    }

    // C. ImportTypeNode: `type User = import('@prisma/client').User;`
    if (ts.isImportTypeNode(node)) {
      let specifier: string | undefined;
      if (ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
        specifier = node.argument.literal.text;
      } else if (ts.isStringLiteral(node.argument as unknown as ts.Node)) {
        specifier = (node.argument as unknown as ts.StringLiteral).text;
      }

      if (specifier) {
        inspectSpecifier(specifier, 'import-type-node', node);
      } else {
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart());
        violations.push({
          sourceFile: relativeSource,
          line: line + 1,
          kind: 'import-type-node',
          specifier: '(non-literal expression)',
          resolvedPath: '',
          isWithinDomain: false,
          violations: ['ImportTypeNode with non-literal argument detected in Domain Layer'],
        });
      }
    }

    // D. ImportEqualsDeclaration: `import database = require('some-database-package');`
    if (ts.isImportEqualsDeclaration(node)) {
      if (ts.isExternalModuleReference(node.moduleReference)) {
        const expr = node.moduleReference.expression;
        if (expr && ts.isStringLiteral(expr)) {
          inspectSpecifier(expr.text, 'import-equals', node);
        } else {
          const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart());
          violations.push({
            sourceFile: relativeSource,
            line: line + 1,
            kind: 'import-equals',
            specifier: '(non-literal expression)',
            resolvedPath: '',
            isWithinDomain: false,
            violations: ['ImportEqualsDeclaration with non-literal require specifier detected'],
          });
        }
      }
    }

    // E. Dynamic import(...) & require(...)
    if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const arg = node.arguments[0];
        if (arg && ts.isStringLiteral(arg)) {
          inspectSpecifier(arg.text, 'dynamic-import', node);
        } else {
          const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart());
          violations.push({
            sourceFile: relativeSource,
            line: line + 1,
            kind: 'dynamic-import',
            specifier: '(non-literal expression)',
            resolvedPath: '',
            isWithinDomain: false,
            violations: ['Dynamic import() with non-literal specifier detected'],
          });
        }
      } else if (
        ts.isIdentifier(node.expression) &&
        node.expression.escapedText === 'require'
      ) {
        const arg = node.arguments[0];
        if (arg && ts.isStringLiteral(arg)) {
          inspectSpecifier(arg.text, 'require', node);
        } else {
          const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart());
          violations.push({
            sourceFile: relativeSource,
            line: line + 1,
            kind: 'require',
            specifier: '(non-literal expression)',
            resolvedPath: '',
            isWithinDomain: false,
            violations: ['CommonJS require() call detected in Domain Layer'],
          });
        }
      }
    }

    ts.forEachChild(node, walk);
  }

  walk(sourceFile);
  return { inspectedNodes, violations };
}

describe('Domain Purity AST Audit (Phase 1.4-A)', () => {
  const rootDir = path.resolve(__dirname, '../../../..');
  const commonDomainDir = path.resolve(rootDir, 'apps/api/src/common/domain');
  const modulesDir = path.resolve(rootDir, 'apps/api/src/modules');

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

  // Gather all Domain Layer TypeScript files
  const domainFiles: string[] = [];
  if (fs.existsSync(commonDomainDir)) {
    domainFiles.push(...getTsFiles(commonDomainDir));
  }
  if (fs.existsSync(modulesDir)) {
    const moduleEntries = fs.readdirSync(modulesDir, { withFileTypes: true });
    for (const m of moduleEntries) {
      if (m.isDirectory()) {
        const modDomain = path.join(modulesDir, m.name, 'domain');
        if (fs.existsSync(modDomain)) {
          domainFiles.push(...getTsFiles(modDomain));
        }
      }
    }
  }

  it('should discover exactly 51 TypeScript files in Domain Layer', () => {
    assert.strictEqual(
      domainFiles.length,
      51,
      `Expected exactly 51 Domain TypeScript files, but found ${domainFiles.length}`
    );
  });

  it('should parse AST of all discovered domain files and verify 100% purity (including ImportTypeNode & ImportEqualsDeclaration)', () => {
    const allInspectedNodes: AstImportRecord[] = [];
    const allViolations: AstImportRecord[] = [];

    for (const filePath of domainFiles) {
      const content = fs.readFileSync(filePath, 'utf-8');
      const { inspectedNodes, violations } = auditSourceFileAst(
        filePath,
        content,
        rootDir,
        commonDomainDir,
        modulesDir
      );

      allInspectedNodes.push(...inspectedNodes);
      allViolations.push(...violations);
    }

    const importsCount = allInspectedNodes.filter((n) => n.kind === 'import' || n.kind === 'import-type').length;
    const reExportsCount = allInspectedNodes.filter((n) => n.kind === 'export-from').length;
    const importTypeNodesCount = allInspectedNodes.filter((n) => n.kind === 'import-type-node').length;
    const importEqualsCount = allInspectedNodes.filter((n) => n.kind === 'import-equals').length;
    const dynamicImportsCount = allInspectedNodes.filter((n) => n.kind === 'dynamic-import').length;
    const requiresCount = allInspectedNodes.filter((n) => n.kind === 'require').length;

    console.log(
      `[AST Audit Stats] Audited Files: ${domainFiles.length}, Inspected Dependency Nodes: ${allInspectedNodes.length} ` +
      `(Static Imports: ${importsCount}, Re-exports: ${reExportsCount}, ImportTypeNodes: ${importTypeNodesCount}, ` +
      `ImportEquals: ${importEqualsCount}, Dynamic imports: ${dynamicImportsCount}, Requires: ${requiresCount}), ` +
      `Violations: ${allViolations.length}`
    );

    assert.ok(
      allInspectedNodes.length > 50,
      `Expected at least 50 dependency nodes, inspected: ${allInspectedNodes.length}`
    );

    // Assert that ZERO violations exist
    assert.strictEqual(
      allViolations.length,
      0,
      `Detected ${allViolations.length} AST domain purity violations:\n` +
        allViolations.map((v) => `  ${v.sourceFile}:${v.line} -> ${v.specifier}: ${v.violations.join('; ')}`).join('\n')
    );
  });

  // Coverage tests for AST completeness check (ensuring detector flags forbidden constructs)
  describe('AST Completeness & Detection Verification (Fixtures)', () => {
    const fakeDomainFile = path.resolve(commonDomainDir, 'exceptions/domain.exception.ts');

    it('should detect forbidden external package in ImportTypeNode (e.g. type User = import("@prisma/client").User)', () => {
      const snippet = `
        export type PrismaUser = import('@prisma/client').User;
        export type NestModule = import('@nestjs/common').Module;
      `;
      const { inspectedNodes, violations } = auditSourceFileAst(
        fakeDomainFile,
        snippet,
        rootDir,
        commonDomainDir,
        modulesDir
      );

      assert.strictEqual(inspectedNodes.length, 2);
      assert.strictEqual(inspectedNodes[0].kind, 'import-type-node');
      assert.strictEqual(inspectedNodes[1].kind, 'import-type-node');
      assert.strictEqual(violations.length, 2);
      assert.ok(violations[0].violations[0].includes('Forbidden external package: "@prisma/client"'));
      assert.ok(violations[1].violations[0].includes('Forbidden external package: "@nestjs/common"'));
    });

    it('should detect forbidden external package in ImportEqualsDeclaration (e.g. import db = require("pg"))', () => {
      const snippet = `
        import pg = require('pg');
        import redis = require('ioredis');
      `;
      const { inspectedNodes, violations } = auditSourceFileAst(
        fakeDomainFile,
        snippet,
        rootDir,
        commonDomainDir,
        modulesDir
      );

      assert.strictEqual(inspectedNodes.length, 2);
      assert.strictEqual(inspectedNodes[0].kind, 'import-equals');
      assert.strictEqual(inspectedNodes[1].kind, 'import-equals');
      assert.strictEqual(violations.length, 2);
      assert.ok(violations[0].violations[0].includes('Forbidden external package: "pg"'));
      assert.ok(violations[1].violations[0].includes('Forbidden external package: "ioredis"'));
    });

    it('should detect Node.js built-ins in ImportTypeNode and ImportEqualsDeclaration', () => {
      const snippet = `
        export type ReadStream = import('node:fs').ReadStream;
        import http = require('http');
      `;
      const { inspectedNodes, violations } = auditSourceFileAst(
        fakeDomainFile,
        snippet,
        rootDir,
        commonDomainDir,
        modulesDir
      );

      assert.strictEqual(inspectedNodes.length, 2);
      assert.strictEqual(violations.length, 2);
      assert.ok(violations[0].violations.some((v) => v.includes('Forbidden Node.js built-in module: "node:fs"')));
      assert.ok(violations[1].violations.some((v) => v.includes('Forbidden Node.js built-in module: "http"')));
    });

    it('should ALLOW relative ImportTypeNode and ImportEqualsDeclaration referencing files within domain boundary', () => {
      // Relative import inside common/domain pointing to existing domain.exception.ts
      const snippet = `
        export type BaseException = import('./domain.exception').DomainException;
      `;
      const { inspectedNodes, violations } = auditSourceFileAst(
        fakeDomainFile,
        snippet,
        rootDir,
        commonDomainDir,
        modulesDir
      );

      assert.strictEqual(inspectedNodes.length, 1);
      assert.strictEqual(inspectedNodes[0].kind, 'import-type-node');
      assert.strictEqual(inspectedNodes[0].isWithinDomain, true);
      assert.strictEqual(violations.length, 0);
    });

    it('should detect relative imports that breach the Domain Layer boundary', () => {
      const snippet = `
        import { CandidateService } from '../../../candidate/application/candidate.service';
      `;
      const { inspectedNodes, violations } = auditSourceFileAst(
        fakeDomainFile,
        snippet,
        rootDir,
        commonDomainDir,
        modulesDir
      );

      assert.strictEqual(inspectedNodes.length, 1);
      assert.strictEqual(inspectedNodes[0].isWithinDomain, false);
      assert.strictEqual(violations.length, 1);
      assert.ok(violations[0].violations[0].includes('Relative import breaches Domain boundary'));
    });

    it('should produce ZERO false positives for standard ECMAScript/TypeScript built-ins and constructs', () => {
      const snippet = `
        export class StandardConstructsCheck {
          private readonly createdAt: Date = new Date();
          private readonly ids: Set<string> = new Set();
          private readonly map: Map<string, number> = new Map();
          private readonly items: Array<string> = [];
          private readonly data: Record<string, unknown> = {};

          public async execute(): Promise<void> {
            try {
              const num = Math.floor(10.5);
              const regex = new RegExp('^[a-z]+$');
              const json = JSON.parse('{}');
              if (!num || !regex || !json) {
                throw new Error('Standard error construct');
              }
            } catch (err: unknown) {
              if (err instanceof Error) {
                // valid standard handling
              }
            }
          }
        }
      `;
      const { inspectedNodes, violations } = auditSourceFileAst(
        fakeDomainFile,
        snippet,
        rootDir,
        commonDomainDir,
        modulesDir
      );

      assert.strictEqual(inspectedNodes.length, 0, 'Standard JS/TS constructs should not be flagged as dependency nodes');
      assert.strictEqual(violations.length, 0, 'Standard JS/TS constructs must have zero violations');
    });
  });
});
