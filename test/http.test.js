'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/app');

function request(server, method, path, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

test('http layer: health, security headers, auth gating, 404 shape', async (t) => {
  const server = createApp().listen(0);
  t.after(() => server.close());

  const health = await request(server, 'GET', '/health');
  assert.equal(health.status, 200);
  assert.equal(health.headers['x-powered-by'], undefined);
  assert.ok(health.headers['x-request-id'], 'request id header set');

  const noAuth = await request(server, 'GET', '/api/students');
  assert.equal(noAuth.status, 401, 'protected routes reject anonymous callers before touching the database');

  const badToken = await request(server, 'GET', '/api/students', { authorization: 'Bearer not-a-jwt' });
  assert.equal(badToken.status, 401);

  // Auth runs before the 404 handler, so anonymous callers cannot probe which routes exist
  const unknown = await request(server, 'GET', '/api/does-not-exist');
  assert.equal(unknown.status, 401);
  assert.ok(!/stack/i.test(unknown.body), 'no stack traces in responses');
});
