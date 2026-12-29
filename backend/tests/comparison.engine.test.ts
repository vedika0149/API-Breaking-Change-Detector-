import { describe, expect, it } from 'vitest';
import orders30 from './fixtures/comparisons/orders-30.json';
import orders31 from './fixtures/comparisons/orders-31.json';
import ordersExpected from './fixtures/comparisons/orders-expected.json';
import petstoreExpected from './fixtures/comparisons/petstore-expected.json';
import petstoreV1 from './fixtures/comparisons/petstore-v1.json';
import petstoreV2 from './fixtures/comparisons/petstore-v2.json';
import usersAllofExpected from './fixtures/comparisons/users-allof-expected.json';
import usersAllofV1 from './fixtures/comparisons/users-allof-v1.json';
import usersAllofV2 from './fixtures/comparisons/users-allof-v2.json';
import { compareSpecs } from '../src/modules/comparison/engine/compareSpecs';
import {
  ComparisonEngineError,
  type ChangeSeverity,
  type ChangeType,
  type SpecInput,
} from '../src/modules/comparison/engine/engine.types';

function makeOas3(overrides: Record<string, unknown> = {}): SpecInput {
  return {
    specVersion: 'openapi3.0',
    content: {
      openapi: '3.0.3',
      info: { title: 'Test API', version: '1.0.0' },
      paths: {},
      ...overrides,
    },
  };
}

function opDoc(
  path: string,
  method: string,
  opObj: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): SpecInput {
  return makeOas3({
    paths: {
      [path]: {
        [method]: opObj,
      },
    },
    ...extra,
  });
}

describe('Phase 5 Comparison Engine — Change Catalog (it.each)', () => {
  const catalogCases: Array<{
    changeType: ChangeType;
    severity: ChangeSeverity;
    isBreaking: boolean;
    oldSpec: SpecInput;
    newSpec: SpecInput;
    expectedLocation?: string;
    reverseType?: ChangeType;
  }> = [
    // --- CRITICAL ---
    {
      changeType: 'path_removed',
      severity: 'critical',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'get', { responses: { '200': { description: 'ok' } } }),
      newSpec: makeOas3({ paths: {} }),
      expectedLocation: 'path',
      reverseType: 'path_added',
    },
    {
      changeType: 'operation_removed',
      severity: 'critical',
      isBreaking: true,
      oldSpec: makeOas3({
        paths: {
          '/pets': {
            get: { responses: { '200': { description: 'ok' } } },
            delete: { responses: { '204': { description: 'deleted' } } },
          },
        },
      }),
      newSpec: opDoc('/pets', 'get', { responses: { '200': { description: 'ok' } } }),
      expectedLocation: 'operation',
      reverseType: 'operation_added',
    },
    {
      changeType: 'request_param_added_required',
      severity: 'critical',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'get', { responses: { '200': { description: 'ok' } } }),
      newSpec: opDoc('/pets', 'get', {
        parameters: [{ name: 'tenantId', in: 'query', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'ok' } },
      }),
      expectedLocation: 'request.param.query.tenantId',
      reverseType: 'request_param_removed',
    },
    {
      changeType: 'request_body_added_required',
      severity: 'critical',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'post', { responses: { '201': { description: 'created' } } }),
      newSpec: opDoc('/pets', 'post', {
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object' } } },
        },
        responses: { '201': { description: 'created' } },
      }),
      expectedLocation: 'request.body',
    },
    {
      changeType: 'request_property_added_required',
      severity: 'critical',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'post', {
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object', properties: {} } } },
        },
        responses: { '201': { description: 'created' } },
      }),
      newSpec: opDoc('/pets', 'post', {
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name'],
                properties: { name: { type: 'string' } },
              },
            },
          },
        },
        responses: { '201': { description: 'created' } },
      }),
      expectedLocation: 'request.body.application/json.properties.name',
    },
    {
      changeType: 'response_success_code_removed',
      severity: 'critical',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'get', { responses: { '200': { description: 'ok' } } }),
      newSpec: opDoc('/pets', 'get', { responses: { '404': { description: 'not found' } } }),
      expectedLocation: 'response.200',
      reverseType: 'response_code_added',
    },
    {
      changeType: 'response_property_removed',
      severity: 'critical',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'get', {
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { id: { type: 'string' } } },
              },
            },
          },
        },
      }),
      newSpec: opDoc('/pets', 'get', {
        responses: {
          '200': {
            description: 'ok',
            content: { 'application/json': { schema: { type: 'object', properties: {} } } },
          },
        },
      }),
      expectedLocation: 'response.200.content.application/json.properties.id',
      reverseType: 'response_property_added',
    },
    {
      changeType: 'property_type_changed_incompatible',
      severity: 'critical',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'get', {
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { id: { type: 'string' } } },
              },
            },
          },
        },
      }),
      newSpec: opDoc('/pets', 'get', {
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { id: { type: 'integer' } } },
              },
            },
          },
        },
      }),
      expectedLocation: 'response.200.content.application/json.properties.id',
    },
    {
      changeType: 'security_requirement_added',
      severity: 'critical',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'get', { responses: { '200': { description: 'ok' } } }),
      newSpec: opDoc('/pets', 'get', {
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'ok' } },
      }),
      expectedLocation: 'operation.security',
    },

    // --- MAJOR ---
    {
      changeType: 'request_param_became_required',
      severity: 'major',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'get', {
        parameters: [{ name: 'limit', in: 'query', required: false, schema: { type: 'integer' } }],
        responses: { '200': { description: 'ok' } },
      }),
      newSpec: opDoc('/pets', 'get', {
        parameters: [{ name: 'limit', in: 'query', required: true, schema: { type: 'integer' } }],
        responses: { '200': { description: 'ok' } },
      }),
      expectedLocation: 'request.param.query.limit',
      reverseType: 'constraint_relaxed',
    },
    {
      changeType: 'request_property_became_required',
      severity: 'major',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'post', {
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { tag: { type: 'string' } } },
            },
          },
        },
        responses: { '201': { description: 'created' } },
      }),
      newSpec: opDoc('/pets', 'post', {
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['tag'],
                properties: { tag: { type: 'string' } },
              },
            },
          },
        },
        responses: { '201': { description: 'created' } },
      }),
      expectedLocation: 'request.body.application/json.properties.tag',
      reverseType: 'constraint_relaxed',
    },
    {
      changeType: 'request_param_removed',
      severity: 'major',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'get', {
        parameters: [{ name: 'filter', in: 'query', required: false, schema: { type: 'string' } }],
        responses: { '200': { description: 'ok' } },
      }),
      newSpec: opDoc('/pets', 'get', { responses: { '200': { description: 'ok' } } }),
      expectedLocation: 'request.param.query.filter',
      reverseType: 'request_param_added_optional',
    },
    {
      changeType: 'request_enum_value_removed',
      severity: 'major',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'get', {
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['open', 'closed'] } },
        ],
        responses: { '200': { description: 'ok' } },
      }),
      newSpec: opDoc('/pets', 'get', {
        parameters: [{ name: 'status', in: 'query', schema: { type: 'string', enum: ['open'] } }],
        responses: { '200': { description: 'ok' } },
      }),
      expectedLocation: 'request.param.query.status.enum',
      reverseType: 'request_enum_value_added',
    },
    {
      changeType: 'request_constraint_tightened',
      severity: 'major',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'get', {
        parameters: [{ name: 'q', in: 'query', schema: { type: 'string', maxLength: 100 } }],
        responses: { '200': { description: 'ok' } },
      }),
      newSpec: opDoc('/pets', 'get', {
        parameters: [{ name: 'q', in: 'query', schema: { type: 'string', maxLength: 20 } }],
        responses: { '200': { description: 'ok' } },
      }),
      expectedLocation: 'request.param.query.q.maxLength',
      reverseType: 'constraint_relaxed',
    },
    {
      changeType: 'response_property_became_optional',
      severity: 'major',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'get', {
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['id'],
                  properties: { id: { type: 'string' } },
                },
              },
            },
          },
        },
      }),
      newSpec: opDoc('/pets', 'get', {
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { id: { type: 'string' } } },
              },
            },
          },
        },
      }),
      expectedLocation: 'response.200.content.application/json.properties.id',
      reverseType: 'constraint_relaxed',
    },
    {
      changeType: 'response_enum_value_added',
      severity: 'major',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'get', {
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': {
                schema: { type: 'string', enum: ['available', 'pending'] },
              },
            },
          },
        },
      }),
      newSpec: opDoc('/pets', 'get', {
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': {
                schema: { type: 'string', enum: ['available', 'pending', 'sold'] },
              },
            },
          },
        },
      }),
      expectedLocation: 'response.200.content.application/json.enum',
      reverseType: 'constraint_relaxed',
    },
    {
      changeType: 'response_media_type_removed',
      severity: 'major',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'get', {
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': { schema: { type: 'string' } },
              'application/xml': { schema: { type: 'string' } },
            },
          },
        },
      }),
      newSpec: opDoc('/pets', 'get', {
        responses: {
          '200': {
            description: 'ok',
            content: { 'application/json': { schema: { type: 'string' } } },
          },
        },
      }),
      expectedLocation: 'response.200.content.application/xml',
    },
    {
      changeType: 'request_media_type_removed',
      severity: 'major',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'post', {
        requestBody: {
          content: {
            'application/json': { schema: { type: 'object' } },
            'text/plain': { schema: { type: 'string' } },
          },
        },
        responses: { '201': { description: 'created' } },
      }),
      newSpec: opDoc('/pets', 'post', {
        requestBody: {
          content: { 'application/json': { schema: { type: 'object' } } },
        },
        responses: { '201': { description: 'created' } },
      }),
      expectedLocation: 'request.body.text/plain',
    },
    {
      changeType: 'response_success_code_changed',
      severity: 'major',
      isBreaking: true,
      oldSpec: opDoc('/pets', 'post', { responses: { '200': { description: 'ok' } } }),
      newSpec: opDoc('/pets', 'post', { responses: { '201': { description: 'created' } } }),
      expectedLocation: 'response.200',
    },

    // --- MINOR ---
    {
      changeType: 'path_added',
      severity: 'minor',
      isBreaking: false,
      oldSpec: makeOas3({ paths: {} }),
      newSpec: opDoc('/pets', 'get', { responses: { '200': { description: 'ok' } } }),
      expectedLocation: 'path',
      reverseType: 'path_removed',
    },
    {
      changeType: 'operation_added',
      severity: 'minor',
      isBreaking: false,
      oldSpec: opDoc('/pets', 'get', { responses: { '200': { description: 'ok' } } }),
      newSpec: makeOas3({
        paths: {
          '/pets': {
            get: { responses: { '200': { description: 'ok' } } },
            post: { responses: { '201': { description: 'created' } } },
          },
        },
      }),
      expectedLocation: 'operation',
      reverseType: 'operation_removed',
    },
    {
      changeType: 'request_param_added_optional',
      severity: 'minor',
      isBreaking: false,
      oldSpec: opDoc('/pets', 'get', { responses: { '200': { description: 'ok' } } }),
      newSpec: opDoc('/pets', 'get', {
        parameters: [{ name: 'tag', in: 'query', required: false, schema: { type: 'string' } }],
        responses: { '200': { description: 'ok' } },
      }),
      expectedLocation: 'request.param.query.tag',
      reverseType: 'request_param_removed',
    },
    {
      changeType: 'request_property_added_optional',
      severity: 'minor',
      isBreaking: false,
      oldSpec: opDoc('/pets', 'post', {
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object', properties: {} } } },
        },
        responses: { '201': { description: 'created' } },
      }),
      newSpec: opDoc('/pets', 'post', {
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { note: { type: 'string' } } },
            },
          },
        },
        responses: { '201': { description: 'created' } },
      }),
      expectedLocation: 'request.body.application/json.properties.note',
    },
    {
      changeType: 'response_property_added',
      severity: 'minor',
      isBreaking: false,
      oldSpec: opDoc('/pets', 'get', {
        responses: {
          '200': {
            description: 'ok',
            content: { 'application/json': { schema: { type: 'object', properties: {} } } },
          },
        },
      }),
      newSpec: opDoc('/pets', 'get', {
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { createdAt: { type: 'string' } } },
              },
            },
          },
        },
      }),
      expectedLocation: 'response.200.content.application/json.properties.createdAt',
      reverseType: 'response_property_removed',
    },
    {
      changeType: 'response_code_added',
      severity: 'minor',
      isBreaking: false,
      oldSpec: opDoc('/pets', 'get', { responses: { '200': { description: 'ok' } } }),
      newSpec: opDoc('/pets', 'get', {
        responses: { '200': { description: 'ok' }, '429': { description: 'rate limited' } },
      }),
      expectedLocation: 'response.429',
    },
    {
      changeType: 'request_enum_value_added',
      severity: 'minor',
      isBreaking: false,
      oldSpec: opDoc('/pets', 'get', {
        parameters: [{ name: 'role', in: 'query', schema: { type: 'string', enum: ['user'] } }],
        responses: { '200': { description: 'ok' } },
      }),
      newSpec: opDoc('/pets', 'get', {
        parameters: [
          { name: 'role', in: 'query', schema: { type: 'string', enum: ['user', 'viewer'] } },
        ],
        responses: { '200': { description: 'ok' } },
      }),
      expectedLocation: 'request.param.query.role.enum',
      reverseType: 'request_enum_value_removed',
    },
    {
      changeType: 'constraint_relaxed',
      severity: 'minor',
      isBreaking: false,
      oldSpec: opDoc('/pets', 'get', {
        parameters: [{ name: 'q', in: 'query', schema: { type: 'string', maxLength: 20 } }],
        responses: { '200': { description: 'ok' } },
      }),
      newSpec: opDoc('/pets', 'get', {
        parameters: [{ name: 'q', in: 'query', schema: { type: 'string', maxLength: 100 } }],
        responses: { '200': { description: 'ok' } },
      }),
      expectedLocation: 'request.param.query.q.maxLength',
      reverseType: 'request_constraint_tightened',
    },
    {
      changeType: 'deprecated_added',
      severity: 'minor',
      isBreaking: false,
      oldSpec: opDoc('/pets', 'get', { responses: { '200': { description: 'ok' } } }),
      newSpec: opDoc('/pets', 'get', {
        deprecated: true,
        responses: { '200': { description: 'ok' } },
      }),
      expectedLocation: 'operation.deprecated',
    },
    {
      changeType: 'operation_id_changed',
      severity: 'minor',
      isBreaking: false,
      oldSpec: opDoc('/pets', 'get', {
        operationId: 'getPets',
        responses: { '200': { description: 'ok' } },
      }),
      newSpec: opDoc('/pets', 'get', {
        operationId: 'listPets',
        responses: { '200': { description: 'ok' } },
      }),
      expectedLocation: 'operation.operationId',
    },

    // --- INFO ---
    {
      changeType: 'description_changed',
      severity: 'info',
      isBreaking: false,
      oldSpec: opDoc('/pets', 'get', {
        description: 'Old desc',
        responses: { '200': { description: 'ok' } },
      }),
      newSpec: opDoc('/pets', 'get', {
        description: 'New desc',
        responses: { '200': { description: 'ok' } },
      }),
      expectedLocation: 'operation.description',
    },
    {
      changeType: 'summary_changed',
      severity: 'info',
      isBreaking: false,
      oldSpec: opDoc('/pets', 'get', {
        summary: 'Old sum',
        responses: { '200': { description: 'ok' } },
      }),
      newSpec: opDoc('/pets', 'get', {
        summary: 'New sum',
        responses: { '200': { description: 'ok' } },
      }),
      expectedLocation: 'operation.summary',
    },
    {
      changeType: 'example_changed',
      severity: 'info',
      isBreaking: false,
      oldSpec: opDoc('/pets', 'get', {
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': { schema: { type: 'string', example: 'dog' } },
            },
          },
        },
      }),
      newSpec: opDoc('/pets', 'get', {
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': { schema: { type: 'string', example: 'cat' } },
            },
          },
        },
      }),
      expectedLocation: 'response.200.content.application/json.example',
    },
    {
      changeType: 'tags_changed',
      severity: 'info',
      isBreaking: false,
      oldSpec: opDoc('/pets', 'get', {
        tags: ['pets'],
        responses: { '200': { description: 'ok' } },
      }),
      newSpec: opDoc('/pets', 'get', {
        tags: ['animals'],
        responses: { '200': { description: 'ok' } },
      }),
      expectedLocation: 'operation.tags',
    },
    {
      changeType: 'server_changed',
      severity: 'info',
      isBreaking: false,
      oldSpec: makeOas3({ servers: [{ url: 'https://v1.api.dev' }] }),
      newSpec: makeOas3({ servers: [{ url: 'https://v2.api.dev' }] }),
      expectedLocation: 'servers',
    },
    {
      changeType: 'path_param_renamed',
      severity: 'info',
      isBreaking: false,
      oldSpec: opDoc('/users/{id}', 'get', {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'ok' } },
      }),
      newSpec: opDoc('/users/{userId}', 'get', {
        parameters: [{ name: 'userId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'ok' } },
      }),
      expectedLocation: 'path.param.userId',
    },
    {
      changeType: 'title_version_changed',
      severity: 'info',
      isBreaking: false,
      oldSpec: makeOas3({ info: { title: 'Test API', version: '1.0.0' } }),
      newSpec: makeOas3({ info: { title: 'Test API', version: '1.1.0' } }),
      expectedLocation: 'info',
    },
  ];

  it.each(catalogCases)(
    'detects $changeType ($severity, breaking=$isBreaking)',
    (tc) => {
      const res = compareSpecs(tc.oldSpec, tc.newSpec);
      const match = res.changes.find((c) => c.changeType === tc.changeType);
      expect(match).toBeDefined();
      expect(match?.severity).toBe(tc.severity);
      expect(match?.isBreaking).toBe(tc.isBreaking);
      if (tc.expectedLocation) {
        expect(match?.location).toBe(tc.expectedLocation);
      }

      if (tc.reverseType) {
        const rev = compareSpecs(tc.newSpec, tc.oldSpec);
        expect(rev.changes.some((c) => c.changeType === tc.reverseType)).toBe(true);
      }
    },
  );
});

describe('Phase 5 Comparison Engine — Reverse Direction (added <-> removed)', () => {
  const reverseCases: Array<{
    name: string;
    oldSpec: SpecInput;
    newSpec: SpecInput;
    forwardType: ChangeType;
    reverseType: ChangeType;
  }> = [
    {
      name: 'path_removed <-> path_added',
      oldSpec: opDoc('/items', 'get', { responses: { '200': { description: 'ok' } } }),
      newSpec: makeOas3({ paths: {} }),
      forwardType: 'path_removed',
      reverseType: 'path_added',
    },
    {
      name: 'operation_removed <-> operation_added',
      oldSpec: makeOas3({
        paths: {
          '/items': {
            get: { responses: { '200': { description: 'ok' } } },
            delete: { responses: { '204': { description: 'deleted' } } },
          },
        },
      }),
      newSpec: opDoc('/items', 'get', { responses: { '200': { description: 'ok' } } }),
      forwardType: 'operation_removed',
      reverseType: 'operation_added',
    },
    {
      name: 'request_param_added_required <-> request_param_removed',
      oldSpec: opDoc('/items', 'get', { responses: { '200': { description: 'ok' } } }),
      newSpec: opDoc('/items', 'get', {
        parameters: [{ name: 'q', in: 'query', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'ok' } },
      }),
      forwardType: 'request_param_added_required',
      reverseType: 'request_param_removed',
    },
    {
      name: 'request_param_added_optional <-> request_param_removed',
      oldSpec: opDoc('/items', 'get', { responses: { '200': { description: 'ok' } } }),
      newSpec: opDoc('/items', 'get', {
        parameters: [{ name: 'q', in: 'query', required: false, schema: { type: 'string' } }],
        responses: { '200': { description: 'ok' } },
      }),
      forwardType: 'request_param_added_optional',
      reverseType: 'request_param_removed',
    },
    {
      name: 'response_property_removed <-> response_property_added',
      oldSpec: opDoc('/items', 'get', {
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' } } },
              },
            },
          },
        },
      }),
      newSpec: opDoc('/items', 'get', {
        responses: {
          '200': {
            description: 'ok',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { id: { type: 'string' } } },
              },
            },
          },
        },
      }),
      forwardType: 'response_property_removed',
      reverseType: 'response_property_added',
    },
    {
      name: 'response_success_code_removed <-> response_code_added',
      oldSpec: opDoc('/items', 'get', {
        responses: { '200': { description: 'ok' }, '201': { description: 'created' } },
      }),
      newSpec: opDoc('/items', 'get', {
        responses: { '200': { description: 'ok' } },
      }),
      forwardType: 'response_success_code_removed',
      reverseType: 'response_code_added',
    },
    {
      name: 'request_enum_value_removed <-> request_enum_value_added',
      oldSpec: opDoc('/items', 'get', {
        parameters: [
          { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['a', 'b'] } },
        ],
        responses: { '200': { description: 'ok' } },
      }),
      newSpec: opDoc('/items', 'get', {
        parameters: [
          { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['a'] } },
        ],
        responses: { '200': { description: 'ok' } },
      }),
      forwardType: 'request_enum_value_removed',
      reverseType: 'request_enum_value_added',
    },
    {
      name: 'request_constraint_tightened <-> constraint_relaxed',
      oldSpec: opDoc('/items', 'get', {
        parameters: [
          { name: 'limit', in: 'query', required: false, schema: { type: 'integer', maximum: 100 } },
        ],
        responses: { '200': { description: 'ok' } },
      }),
      newSpec: opDoc('/items', 'get', {
        parameters: [
          { name: 'limit', in: 'query', required: false, schema: { type: 'integer', maximum: 50 } },
        ],
        responses: { '200': { description: 'ok' } },
      }),
      forwardType: 'request_constraint_tightened',
      reverseType: 'constraint_relaxed',
    },
  ];

  it.each(reverseCases)('$name', (tc) => {
    const fwd = compareSpecs(tc.oldSpec, tc.newSpec);
    expect(fwd.changes.some((c) => c.changeType === tc.forwardType)).toBe(true);
    const rev = compareSpecs(tc.newSpec, tc.oldSpec);
    expect(rev.changes.some((c) => c.changeType === tc.reverseType)).toBe(true);
  });
});

describe('Phase 5 Comparison Engine — Golden Pairs (Committed JSON)', () => {
  const goldenFixtures: Array<{
    name: string;
    oldContent: Record<string, unknown>;
    oldVersion: string;
    newContent: Record<string, unknown>;
    newVersion: string;
    expected: Record<string, unknown>;
  }> = [
    {
      name: 'Petstore v1 -> v2 (Swagger 2.0)',
      oldContent: petstoreV1,
      oldVersion: 'openapi2',
      newContent: petstoreV2,
      newVersion: 'openapi2',
      expected: petstoreExpected,
    },
    {
      name: 'Orders API 3.0 -> 3.1 (nullable + exclusiveMinimum normalization)',
      oldContent: orders30,
      oldVersion: 'openapi3.0',
      newContent: orders31,
      newVersion: 'openapi3.1',
      expected: ordersExpected,
    },
    {
      name: 'Users API with allOf',
      oldContent: usersAllofV1,
      oldVersion: 'openapi3.0',
      newContent: usersAllofV2,
      newVersion: 'openapi3.0',
      expected: usersAllofExpected,
    },
  ];

  it.each(goldenFixtures)('Golden pair matches committed expected JSON: $name', (gf) => {
    const oldSpec: SpecInput = { specVersion: gf.oldVersion, content: gf.oldContent };
    const newSpec: SpecInput = { specVersion: gf.newVersion, content: gf.newContent };
    const r1 = compareSpecs(oldSpec, newSpec);
    const r2 = compareSpecs(oldSpec, newSpec);
    expect(r1).toEqual(gf.expected);
    expect(r1).toEqual(r2);
  });
});

describe('Phase 5 Comparison Engine — Edge Cases & Limits', () => {
  it('identical specs produce zero changes', () => {
    const base = opDoc('/ping', 'get', { responses: { '200': { description: 'ok' } } });
    expect(compareSpecs(base, base).changes).toHaveLength(0);
  });

  it('path parameter rename emits path_param_renamed with no false removal', () => {
    const oldSpec = opDoc('/users/{id}', 'get', {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      responses: { '200': { description: 'ok' } },
    });
    const newSpec = opDoc('/users/{userId}', 'get', {
      parameters: [{ name: 'userId', in: 'path', required: true, schema: { type: 'string' } }],
      responses: { '200': { description: 'ok' } },
    });
    const res = compareSpecs(oldSpec, newSpec);
    expect(res.changes.map((c) => c.changeType)).toEqual(['path_param_renamed']);
    expect(res.breakingCount).toBe(0);
  });

  it('$ref cycle terminates safely without infinite loop', () => {
    const cyclic = makeOas3({
      components: {
        schemas: {
          Node: {
            type: 'object',
            properties: { next: { $ref: '#/components/schemas/Node' } },
          },
        },
      },
      paths: {
        '/tree': {
          get: {
            responses: {
              '200': {
                description: 'ok',
                content: { 'application/json': { schema: { $ref: '#/components/schemas/Node' } } },
              },
            },
          },
        },
      },
    });
    expect(compareSpecs(cyclic, cyclic).changes).toHaveLength(0);
  });

  it('20-level diamond $ref chain completes without exponential blowup', () => {
    const diamondSchemas: Record<string, unknown> = {};
    for (let i = 0; i < 20; i++) {
      diamondSchemas[`N${i}`] =
        i === 19
          ? { type: 'string' }
          : {
              type: 'object',
              properties: {
                left: { $ref: `#/components/schemas/N${i + 1}` },
                right: { $ref: `#/components/schemas/N${i + 1}` },
              },
            };
    }
    const diamond = makeOas3({
      components: { schemas: diamondSchemas },
      paths: {
        '/d': {
          get: {
            responses: {
              '200': {
                description: 'ok',
                content: { 'application/json': { schema: { $ref: '#/components/schemas/N0' } } },
              },
            },
          },
        },
      },
    });
    expect(compareSpecs(diamond, diamond).changes).toHaveLength(0);
  });

  it('nested allOf merges properties and required fields', () => {
    const oldSpec = makeOas3({
      components: {
        schemas: {
          A: { type: 'object', properties: { a: { type: 'string' } } },
          B: { allOf: [{ $ref: '#/components/schemas/A' }, { type: 'object', properties: { b: { type: 'string' } } }] },
          C: { allOf: [{ $ref: '#/components/schemas/B' }, { type: 'object', properties: { c: { type: 'string' } } }] },
        },
      },
      paths: {
        '/nested': {
          post: {
            requestBody: {
              required: true,
              content: { 'application/json': { schema: { $ref: '#/components/schemas/C' } } },
            },
            responses: { '201': { description: 'ok' } },
          },
        },
      },
    });
    const newSpec = makeOas3({
      components: {
        schemas: {
          A: { type: 'object', required: ['a'], properties: { a: { type: 'string' } } },
          B: { allOf: [{ $ref: '#/components/schemas/A' }, { type: 'object', properties: { b: { type: 'string' } } }] },
          C: { allOf: [{ $ref: '#/components/schemas/B' }, { type: 'object', properties: { c: { type: 'string' } } }] },
        },
      },
      paths: {
        '/nested': {
          post: {
            requestBody: {
              required: true,
              content: { 'application/json': { schema: { $ref: '#/components/schemas/C' } } },
            },
            responses: { '201': { description: 'ok' } },
          },
        },
      },
    });
    const res = compareSpecs(oldSpec, newSpec);
    expect(res.changes.some((c) => c.changeType === 'request_property_became_required')).toBe(true);
  });

  it('3.0 <-> 3.1 nullable and exclusiveMinimum normalization produces zero false positives', () => {
    const o30: SpecInput = {
      specVersion: 'openapi3.0',
      content: {
        openapi: '3.0.3',
        info: { title: 'Norm', version: '1.0.0' },
        paths: {
          '/n': {
            get: {
              responses: {
                '200': {
                  description: 'ok',
                  content: {
                    'application/json': {
                      schema: {
                        type: 'object',
                        properties: {
                          x: { type: 'string', nullable: true },
                          y: { type: 'number', minimum: 1, exclusiveMinimum: true },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    const o31: SpecInput = {
      specVersion: 'openapi3.1',
      content: {
        openapi: '3.1.0',
        info: { title: 'Norm', version: '1.0.0' },
        paths: {
          '/n': {
            get: {
              responses: {
                '200': {
                  description: 'ok',
                  content: {
                    'application/json': {
                      schema: {
                        type: 'object',
                        properties: {
                          x: { type: ['string', 'null'] },
                          y: { type: 'number', exclusiveMinimum: 1 },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    expect(compareSpecs(o30, o31).changes).toHaveLength(0);
  });

  it('missing or odd sub-objects in 3.1 never throw', () => {
    const odd31: SpecInput = {
      specVersion: 'openapi3.1',
      content: {
        openapi: '3.1.0',
        info: { title: 'Odd', version: '1' },
        paths: { '/weird': { get: { responses: { '200': 'not-an-object' } } } },
      },
    };
    expect(() => compareSpecs(odd31, odd31)).not.toThrow();
  });

  it('prototype keys (__proto__, constructor, prototype) in $ref or schema are ignored safely', () => {
    const protoSpec = makeOas3({
      paths: {
        '/p': {
          get: {
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/__proto__/constructor/prototype' },
                  },
                },
              },
            },
          },
        },
      },
    });
    expect(() => compareSpecs(protoSpec, protoSpec)).not.toThrow();
  });

  it('mixed 2.0 and 3.x specs throw COMPARISON_UNSUPPORTED_VERSION_PAIR', () => {
    const base = opDoc('/ping', 'get', { responses: { '200': { description: 'ok' } } });
    const v2: SpecInput = { specVersion: 'openapi2', content: { swagger: '2.0', paths: {} } };
    expect(() => compareSpecs(v2, base)).toThrowError(ComparisonEngineError);
    try {
      compareSpecs(v2, base);
    } catch (e) {
      expect((e as ComparisonEngineError).code).toBe('COMPARISON_UNSUPPORTED_VERSION_PAIR');
    }
  });

  it('determinism: two consecutive runs produce identical output', () => {
    const a = opDoc('/a', 'get', {
      responses: { '200': { description: 'ok' } },
    });
    const b = makeOas3({
      paths: {
        '/a': { get: { responses: { '200': { description: 'updated' } } } },
        '/b': { post: { responses: { '201': { description: 'created' } } } },
      },
    });
    expect(compareSpecs(a, b)).toEqual(compareSpecs(a, b));
  });

  it('enforces maxChanges cap (truncated=true) while preserving full counts', () => {
    const oldPaths: Record<string, unknown> = {};
    for (let i = 0; i < 30; i++) {
      oldPaths[`/r${i}`] = { get: { responses: { '200': { description: 'ok' } } } };
    }
    const res = compareSpecs(makeOas3({ paths: oldPaths }), makeOas3({ paths: {} }), {
      maxChanges: 10,
    });
    expect(res.truncated).toBe(true);
    expect(res.changes).toHaveLength(10);
    expect(res.breakingCount).toBe(30);
    expect(res.criticalCount).toBe(30);
  });

  it('enforces 2 KB oldValue/newValue truncation with _truncated marker', () => {
    const bigExample = { blob: 'D'.repeat(4000) };
    const oldSpec = opDoc('/big', 'get', {
      responses: {
        '200': {
          description: 'ok',
          content: {
            'application/json': {
              schema: { type: 'object', example: bigExample },
            },
          },
        },
      },
    });
    const newSpec = opDoc('/big', 'get', {
      responses: {
        '200': {
          description: 'ok',
          content: {
            'application/json': {
              schema: { type: 'object', example: { blob: `${'D'.repeat(4000)}X` } },
            },
          },
        },
      },
    });
    const res = compareSpecs(oldSpec, newSpec);
    expect(res.nonBreakingCount).toBe(1);
    expect((res.changes[0]?.oldValue as { _truncated?: boolean })?._truncated).toBe(true);
    expect((res.changes[0]?.newValue as { _truncated?: boolean })?._truncated).toBe(true);
  });
});
