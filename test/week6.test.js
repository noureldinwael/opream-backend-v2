'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const realtime = require('../src/services/realtime');
const { COLUMNS } = require('../src/services/exportService');
const { toOpenApi } = require('../scripts/openapi');
const { rateLimit } = require('../src/middlewares/rateLimit');
const { sendPush } = require('../src/services/pushService');
const { AppError } = require('../src/utils/errors');

function fakeStream() {
  const req = new EventEmitter();
  const out = [];
  const res = { writeHead() {}, write(chunk) { out.push(chunk); } };
  return { req, res, out };
}

test('SSE frames carry an event name and a JSON payload', () => {
  assert.equal(realtime.frame('message', { a: 1 }), 'event: message\ndata: {"a":1}\n\n');
});

test('real-time events reach only the targeted users', () => {
  const a = fakeStream();
  const b = fakeStream();
  assert.equal(realtime.subscribe('user-a', a.req, a.res), true);
  assert.equal(realtime.subscribe('user-b', b.req, b.res), true);
  realtime.publish(['user-a'], 'notification', { title: 'x' });
  assert.ok(a.out.some((c) => c.startsWith('event: notification')));
  assert.ok(!b.out.some((c) => c.startsWith('event: notification')), 'user-b must not receive user-a events');
  a.req.emit('close');
  b.req.emit('close');
});

test('a user cannot open more than the allowed number of streams', () => {
  const opened = [];
  for (let i = 0; i < realtime.MAX_STREAMS_PER_USER; i += 1) {
    const s = fakeStream();
    assert.equal(realtime.subscribe('user-cap', s.req, s.res), true);
    opened.push(s);
  }
  const extra = fakeStream();
  assert.equal(realtime.subscribe('user-cap', extra.req, extra.res), false);
  opened.forEach((s) => s.req.emit('close'));
});

test('export columns never include contact details or national IDs', () => {
  for (const type of Object.keys(COLUMNS)) {
    const headers = COLUMNS[type].map((c) => c.header).join(' ');
    assert.doesNotMatch(headers, /mobile|email|national|contact|phone/i, `${type} leaks personal data`);
  }
});

test('OpenAPI output: path params, auth on protected routes, public auth routes', () => {
  const spec = toOpenApi();
  const download = spec.paths['/api/exports/{id}/download'];
  assert.ok(download && download.get, 'download route documented');
  assert.equal(download.get.parameters[0].name, 'id');
  assert.deepEqual(download.get.security, [{ bearerAuth: [] }]);
  assert.equal(spec.paths['/api/auth/login'].post.security, undefined, 'login is public');
  assert.ok(spec.paths['/api/threads/{id}/convert-to-ticket'].post);
});


test('rate limiter rejects requests after the window quota with 429', async () => {
  const limit = rateLimit({
    windowMs: 60_000,
    max: 2,
    name: 'test-limit',
  });

  const req = { ip: '10.0.0.1' };
  const res = { setHeader() {} };
  const calls = [];

  await limit(req, res, (err) => calls.push(err));
  await limit(req, res, (err) => calls.push(err));
  await limit(req, res, (err) => calls.push(err));

  assert.equal(calls.length, 3);

  assert.equal(calls[0], undefined);
  assert.equal(calls[1], undefined);

  assert.ok(calls[2] instanceof AppError);
  assert.equal(calls[2].status, 429);
});


test('push is a no-op when FCM is not configured (no database needed)', async () => {
  delete process.env.FCM_SERVICE_ACCOUNT_JSON_PATH;
  assert.equal(await sendPush(['u1'], { category: 'x', title: 't' }), 0);
});
