import { describe, expect, it } from 'vitest';
import { discoverOpenApiTools } from '../openapi_contract';

export const spec = {
  openapi: '3.1.0', info: { title: 'Example', version: '1' },
  paths: { '/jobs/{id}': { post: {
    operationId: 'submit', parameters: [
      { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
      { name: 'id', in: 'query', schema: { type: 'integer', minimum: 1 } },
    ],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/Input' } } } },
    responses: { '200': { description: 'ok', content: { 'application/json': { schema: { type: 'object' } } } } },
  } } },
  components: { schemas: { Input: { type: 'object', required: ['title'], properties: { title: { type: 'string', minLength: 1 } } } } },
};

describe('OpenAPI operation discovery', () => {
  it('keeps locations separate and resolves request constraints', () => {
    const [tool] = discoverOpenApiTools(spec);
    expect(tool.name).toBe('submit');
    expect(JSON.parse(tool.inputSchemaJson)).toEqual({ type: 'object', additionalProperties: false, required: ['path', 'body'], properties: {
      path: { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } },
      query: { type: 'object', additionalProperties: false, properties: { id: { type: 'integer', minimum: 1 } } },
      body: spec.components.schemas.Input,
    } });
    expect(JSON.parse(tool.executionJson)).toMatchObject({ protocol: 'openapi', method: 'post', route: '/jobs/{id}' });
  });
});

it('refuses remote references without fetching them', () => {
  const changed = structuredClone(spec);
  changed.paths['/jobs/{id}'].post.requestBody.content['application/json'].schema.$ref = 'https://untrusted.example/schema.json';
  expect(() => discoverOpenApiTools(changed)).toThrow('only local $ref');
});

it('ignores nonproduction multipart operations but refuses them when declared', () => {
  const changed = { ...spec, paths: { ...spec.paths, '/upload': { post: { operationId: 'upload', requestBody: { content: { 'multipart/form-data': { schema: {} } } } } } } };
  expect(discoverOpenApiTools(changed, ['submit']).map((tool) => tool.name)).toEqual(['submit']);
  expect(() => discoverOpenApiTools(changed, ['upload'])).toThrow('only JSON');
});

it('rejects duplicate operation IDs across methods', () => {
  const changed = { ...spec, paths: { '/jobs': { get: { operationId: 'submit' }, post: spec.paths['/jobs/{id}'].post } } };
  expect(() => discoverOpenApiTools(changed)).toThrow('duplicate operationId');
});

it('preserves boolean references and intersects sibling schema constraints', async () => {
  const { default: Ajv } = await import('ajv');
  const changed: any = structuredClone(spec);
  changed.components.schemas.Input = false;
  const booleanTool = discoverOpenApiTools(changed)[0];
  expect(new Ajv().validate(JSON.parse(booleanTool.inputSchemaJson), { path: { id: 'a' }, body: {} })).toBe(false);
  changed.components.schemas.Input = { type: 'string', minLength: 10 };
  changed.paths['/jobs/{id}'].post.requestBody.content['application/json'].schema.minLength = 2;
  changed.paths['/jobs/{id}'].post.requestBody.content['application/json'].schema.type = 'string';
  const siblingTool = discoverOpenApiTools(changed)[0];
  const validate = new Ajv().compile(JSON.parse(siblingTool.inputSchemaJson));
  expect(validate({ path: { id: 'a' }, body: 'abc' })).toBe(false);
  expect(validate({ path: { id: 'a' }, body: 'abcdefghij' })).toBe(true);
});
