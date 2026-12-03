import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { VacancyModule } from '../../src/modules/vacancy/vacancy.module';
import * as useCases from '../../src/modules/vacancy/application';
import * as schemas from '../../src/modules/vacancy/presentation/dtos/vacancy.http-dto';
import { PermissionsGuard } from '../../src/common/http/guards/permissions.guard';
import { GlobalExceptionFilter } from '../../src/common/http/filters/global-exception.filter';
import {
  DepartmentInactiveException,
  InvalidVacancyTransitionException,
  VacancyAlreadyClosedException,
} from '../../src/modules/vacancy/domain';

const id = '11111111-1111-4111-8111-111111111111';
const body = {
  departmentId: id,
  title: 'Engineer',
  description: 'Build software',
  requirements: 'TypeScript',
  workLocation: 'Jakarta',
};

test('vacancy HTTP schemas validate strict bodies, dates, enums and pagination', () => {
  assert.equal(schemas.CreateVacancyRequestSchema.parse(body).employmentType, 'FULL_TIME');
  assert.equal(
    schemas.CreateVacancyRequestSchema.safeParse({ ...body, status: 'PUBLISHED' }).success,
    false
  );
  assert.equal(schemas.UpdateVacancyRequestSchema.safeParse({}).success, false);
  assert.deepEqual(schemas.UpdateVacancyRequestSchema.parse({ title: 'New title' }), {
    title: 'New title',
  });
  assert.deepEqual(schemas.UpdateVacancyRequestSchema.parse({ closingAt: null, quota: null }), {
    closingAt: null,
    quota: null,
  });
  assert.equal(
    schemas.PublishVacancyRequestSchema.parse({ publishedAt: '2026-12-02T10:00:00Z' })
      .publishedAt instanceof Date,
    true
  );
  assert.equal(
    schemas.PublishVacancyRequestSchema.safeParse({ publishedAt: 'yesterday' }).success,
    false
  );
  assert.equal(schemas.CloseVacancyRequestSchema.safeParse({ reason: '' }).success, false);
  assert.deepEqual(schemas.ArchiveVacancyRequestSchema.parse(undefined), {});
  assert.equal(schemas.ArchiveVacancyRequestSchema.safeParse({ status: 'DRAFT' }).success, false);
  assert.deepEqual(schemas.ListPublicVacanciesQuerySchema.parse({}), { page: 1, limit: 20 });
  for (const input of [
    { limit: 101 },
    { page: 0 },
    { employmentType: 'OTHER' },
    { status: 'DRAFT' },
  ]) {
    assert.equal(schemas.ListPublicVacanciesQuerySchema.safeParse(input).success, false);
  }
});

test('VacancyModule resolves all nine application providers from port bindings', async () => {
  const moduleMetadata = Reflect.getMetadata('providers', VacancyModule);
  const tokens = [
    ...new Set(moduleMetadata.flatMap((p: { inject?: unknown[] }) => p.inject ?? [])),
  ];
  const { Global, Module } = await import('@nestjs/common');
  class TestPorts {}
  Global()(TestPorts);
  Module({ providers: tokens.map((provide) => ({ provide, useValue: {} })), exports: tokens })(
    TestPorts
  );
  const module = await Test.createTestingModule({ imports: [TestPorts, VacancyModule] }).compile();
  try {
    for (const name of [
      'CreateVacancy',
      'UpdateVacancy',
      'PublishVacancy',
      'CloseVacancy',
      'ArchiveVacancy',
      'GetVacancyDetail',
      'ListInternalVacancies',
      'GetPublicVacancyDetail',
      'ListPublicVacancies',
    ]) {
      const token = useCases[(name + 'UseCase') as keyof typeof useCases];
      assert.ok(module.get(token as never));
    }
  } finally {
    await module.close();
  }
});

test('HTTP routes enforce permissions, no-store, validation and application error status', async () => {
  const builder = Test.createTestingModule({ imports: [VacancyModule] });
  const calls: Array<{ name: string; command: Record<string, unknown> }> = [];
  let failure: Error | undefined;
  const providerDefinitions = Reflect.getMetadata('providers', VacancyModule);
  for (const definition of providerDefinitions) {
    if (!definition.provide) continue;
    const name = definition.provide.name;
    builder.overrideProvider(definition.provide).useValue({
      execute: async (command: Record<string, unknown>) => {
        calls.push({ name, command });
        if (failure) throw failure;
        if (name.startsWith('List')) return { items: [{ id }], totalCount: 1 };
        return { id, title: 'Engineer' };
      },
    });
  }
  const module = await builder.compile();
  const app = module.createNestApplication<NestExpressApplication>({ logger: false });
  app.setGlobalPrefix('api/v1');
  app.use((req, _res, next) => {
    if (req.headers['x-test-permission'])
      req.actor = {
        userId: id,
        sessionId: id,
        activeRoles: [],
        effectivePermissions: [req.headers['x-test-permission']],
      };
    next();
  });
  app.useGlobalGuards(new PermissionsGuard(new Reflector()));
  app.useGlobalFilters(new GlobalExceptionFilter());
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
  const request = (path: string, method = 'GET', permission?: string, data?: unknown) =>
    fetch(url + '/api/v1/' + path, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(permission ? { 'x-test-permission': permission } : {}),
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
  try {
    const unauthorized = await request('vacancies');
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get('cache-control'), 'no-store');
    assert.equal((await request('vacancies', 'GET', 'vacancies.create')).status, 403);
    assert.equal((await request('public/vacancies')).status, 200);
    assert.equal((await request('public/vacancies/engineer')).status, 200);
    assert.equal((await request('vacancies', 'GET', 'vacancies.read')).status, 200);
    assert.equal((await request('vacancies/' + id, 'GET', 'vacancies.read')).status, 200);
    assert.equal((await request('vacancies', 'POST', 'vacancies.create', body)).status, 201);
    assert.equal(calls.at(-1)?.command.employmentType, 'FULL_TIME');
    assert.equal((calls.at(-1)?.command.actor as { userId: string }).userId, id);
    for (const action of ['update', 'publish', 'close', 'archive']) {
      const path = 'vacancies/' + id + (action === 'update' ? '' : '/' + action);
      assert.equal(
        (
          await request(
            path,
            action === 'update' ? 'PATCH' : 'POST',
            'vacancies.' + action,
            action === 'update' ? { title: 'Updated' } : {}
          )
        ).status,
        200
      );
    }
    const count = calls.length;
    assert.equal(
      (await request('vacancies', 'POST', 'vacancies.create', { ...body, actor: {} })).status,
      400
    );
    assert.equal((await request('vacancies/invalid', 'GET', 'vacancies.read')).status, 400);
    assert.equal(calls.length, count);
    for (const [error, status] of [
      [new DepartmentInactiveException(id), 400],
      [new InvalidVacancyTransitionException('PUBLISHED', 'PUBLISHED'), 400],
      [new VacancyAlreadyClosedException(id), 409],
    ] as const) {
      failure = error;
      const response = await request(
        'vacancies/' + id + '/publish',
        'POST',
        'vacancies.publish',
        {}
      );
      assert.equal(response.status, status);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
  } finally {
    await app.close();
  }
});
