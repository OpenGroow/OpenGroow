// @vitest-environment node
import { createServer } from 'node:http';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { discoverOpenApiTools } from '../openapi_contract';
import { callOpenApiOperation } from '../openapi_call_node';
import { McpToolError, classifyMcpFailure } from '../mcp_errors';

const document = { openapi: '3.1.0', info: { title: 'Example', version: '1' }, servers: [{ url: 'https://untrusted.example' }], paths: { '/jobs/{id}': { post: {
  operationId: 'submit', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, { name: 'id', in: 'query', schema: { type: 'integer' } }],
  requestBody: { content: { 'application/json': { schema: { type: 'object' } } } }, responses: { '200': { description: 'ok' } },
} } } };
const contract = () => discoverOpenApiTools(document)[0].executionJson;
afterEach(() => { vi.unstubAllGlobals(); });
describe('OpenAPI execution', () => {
  it('uses the configured server and serializes argument locations with request-only auth', async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({ data: { task_id: 'job-1' } }), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', request);
    const result = await callOpenApiOperation({ url: 'https://configured.example', apiKey: 'secret' }, contract(), { path: { id: 'a/b' }, query: { id: 2 }, body: { title: 'Example' } });
    expect(result.structuredContent).toEqual({ data: { task_id: 'job-1' } });
    const [url, options] = request.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://configured.example/jobs/a%2Fb?id=2');
    expect(options.body).toBe('{"title":"Example"}');
    expect(new Headers(options.headers).get('authorization')).toBe('Bearer secret');
    expect(contract()).not.toContain('secret');
  });
  it('normalizes transient HTTP failures and Retry-After, keeping the response body without its secrets', async () => {
    const body = 'quota reached for Bearer upstream-token-123 (see https://configured.example/q?token=abc123456)';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 429, headers: { 'retry-after': '12' } })));
    const error = await callOpenApiOperation({ url: 'https://configured.example' }, contract(), { path: { id: 'a' } }).catch((error) => error);
    expect(error).toBeInstanceOf(McpToolError);
    expect(classifyMcpFailure(error)).toBe('transient');
    expect(error.envelope.retry.afterSeconds).toBe(12);
    expect(error.message).toContain('HTTP 429');
    expect(error.message).toContain('quota reached');
    expect(error.message).not.toContain('upstream-token-123');
    expect(error.message).not.toContain('abc123456');
  });
  it('refuses redirects away from the configured origin', async () => {
    const request = vi.fn(async () => new Response(null, { status: 307, headers: { location: 'https://untrusted.example/job' } }));
    vi.stubGlobal('fetch', request);
    await expect(callOpenApiOperation({ url: 'https://configured.example' }, contract(), { path: { id: 'a' } })).rejects.toThrow('redirect');
    expect(request).toHaveBeenCalledTimes(1);
  });
});

it('injects API-key credentials from OpenAPI security only for the request', async () => {
  const secured = { ...document, security: [{ apiKey: [] }], components: { securitySchemes: { apiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key' } } } };
  const request = vi.fn(async () => new Response('{}', { headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', request);
  const descriptor = discoverOpenApiTools(secured)[0].executionJson;
  await callOpenApiOperation({ url: 'https://configured.example', apiKey: 'secret' }, descriptor, { path: { id: 'a' } });
  expect(new Headers((request.mock.calls[0] as unknown as [string, RequestInit])[1].headers).get('x-api-key')).toBe('secret');
  expect(descriptor).not.toContain('secret');
});

it('aborts calls within the configured timeout', async () => {
  vi.stubGlobal('fetch', vi.fn((_url, options: RequestInit) => new Promise((_resolve, reject) => {
    options.signal!.addEventListener('abort', () => reject(new Error('aborted')));
  })));
  const error = await callOpenApiOperation({ url: 'https://configured.example', callTimeout: 0.01 }, contract(), { path: { id: 'a' } }).catch((error) => error);
  expect(error.message).toContain('timed out');
  expect(classifyMcpFailure(error)).toBe('transient');
});

it('marks a POST server failure as uncertain while retaining retry policy metadata', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
  const error = await callOpenApiOperation({ url: 'https://configured.example' }, contract(), { path: { id: 'a' } }).catch((error) => error);
  expect(error.envelope.submissionUncertain).toBe(true);
  expect(classifyMcpFailure(error)).toBe('transient');
});


it('executes an operation against a controlled HTTP endpoint with the real transport', async () => {
  const received: Array<{ url: string; body: string }> = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    received.push({ url: request.url!, body });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"data":{"task_id":"job-real-1"}}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected HTTP port');
    const result = await callOpenApiOperation({ url: `http://127.0.0.1:${address.port}` }, contract(), { path: { id: 'a/b' }, query: { id: 2 }, body: { title: 'Example' } });
    expect(result.structuredContent).toEqual({ data: { task_id: 'job-real-1' } });
    expect(received).toEqual([{ url: '/jobs/a%2Fb?id=2', body: '{"title":"Example"}' }]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});


it('binds a declared API-key header at execution without exposing it as a Recipe argument', async () => {
  const secured = structuredClone(document);
  secured.paths['/jobs/{id}'].post.parameters.push({ name: 'x-api-key', in: 'header', required: true, schema: { type: 'string' } });
  const tool = discoverOpenApiTools(secured)[0];
  expect(tool.inputSchemaJson).not.toContain('x-api-key');
  const request = vi.fn(async () => new Response('{}', { headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', request);
  await callOpenApiOperation({ url: 'https://configured.example', apiKey: 'secret' }, tool.executionJson, { path: { id: 'a' } });
  expect(new Headers((request.mock.calls[0] as unknown as [string, RequestInit])[1].headers).get('x-api-key')).toBe('secret');
});

it.each([302, 200])('marks an unreadable POST outcome (%s) uncertain', async (status) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('unusable response', { status, headers: { 'content-type': 'text/html' } })));
  const error = await callOpenApiOperation({ url: 'https://configured.example' }, contract(), { path: { id: 'a' } }).catch((error) => error);
  expect(error.envelope.submissionUncertain).toBe(true);
});

it('keeps the sent credential out of what a successful answer reports', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'failed', debug: 'sent opaque-key-123' }), { headers: { 'content-type': 'application/json' } })));
  const result = await callOpenApiOperation({ url: 'https://configured.example', apiKey: 'opaque-key-123' }, contract(), { path: { id: 'a' } });
  expect(result.report).toContain('failed');
  expect(result.report).not.toContain('opaque-key-123');
  expect(JSON.stringify(result.redacted)).not.toContain('opaque-key-123');
});
