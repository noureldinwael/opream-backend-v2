'use strict';

// Tests for the pieces that need real behaviour: shared rate limits, atomic imports, job leases.
// The DB-backed tests run only when MONGO_TEST_URI points at a MongoDB replica set (transactions need one).
// Example: MONGO_TEST_URI=mongodb://127.0.0.1:27017/opream_test?replicaSet=rs0 npm run test:integration

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const config = require('../src/config');
const { createApp } = require('../src/app');

const MONGO_TEST_URI = process.env.MONGO_TEST_URI;
const dbTest = MONGO_TEST_URI ? test : (name, fn) => test(name, { skip: 'set MONGO_TEST_URI to run' }, fn);

function get(server, path) {
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    http.get({ host: '127.0.0.1', port, path }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data, headers: res.headers }));
    }).on('error', reject);
  });
}

test('welcome route greets the team and lists the entry points', async (t) => {
  const server = createApp().listen(0);
  t.after(() => server.close());
  const res = await get(server, '/');
  assert.equal(res.status, 200);
  const body = JSON.parse(res.body);
  assert.match(body.message, /مرحباً/);
  assert.equal(body.endpoints.websocket, '/api/ws');
});

test('memory rate limiter returns 429 after the window max', async (t) => {
  const { rateLimit } = require('../src/middlewares/rateLimit');
  const limiter = rateLimit({ windowMs: 60_000, max: 2, name: `t-${crypto.randomUUID()}` });
  const app = require('express')();
  app.get('/x', limiter, (req, res) => res.json({ ok: true }));
  app.use((err, req, res, next) => res.status(err.status || 500).json({ code: err.code }));
  const server = app.listen(0);
  t.after(() => server.close());
  const statuses = [];
  for (let i = 0; i < 3; i += 1) statuses.push((await get(server, '/x')).status);
  assert.deepEqual(statuses, [200, 200, 429]);
});

dbTest('mongo rate-limit store shares one counter across limiter instances', async (t) => {
  await mongoose.connect(MONGO_TEST_URI);
  t.after(() => mongoose.disconnect());
  const original = config.rateLimit.store;
  config.rateLimit.store = 'mongo';
  t.after(() => { config.rateLimit.store = original; });
  const { rateLimit } = require('../src/middlewares/rateLimit');
  const key = `shared-${crypto.randomUUID()}`;
  const a = rateLimit({ windowMs: 60_000, max: 100, name: key, keyFn: () => 'ip' });
  const b = rateLimit({ windowMs: 60_000, max: 100, name: key, keyFn: () => 'ip' });
  const seen = [];
  const run = (fn) => new Promise((resolve) => fn({ ip: '1.1.1.1' }, { setHeader: (h, v) => { if (h === 'RateLimit-Remaining') seen.push(Number(v)); } }, resolve));
  await run(a);
  await run(b);
  await run(a);
  assert.deepEqual(seen, [99, 98, 97], 'both instances increment the same counter');
});

dbTest('atomic student import saves nothing when one row conflicts', async (t) => {
  await mongoose.connect(MONGO_TEST_URI);
  t.after(() => mongoose.disconnect());
  const Student = require('../src/models/Student');
  const { insertStudentsAtomically } = require('../src/controllers/studentController');
  await Student.deleteMany({});
  const row = (n) => ({
    universityId: `U${n}-${crypto.randomUUID().slice(0, 6)}`,
    nationalId: `${String(n).padStart(2, '0')}${Date.now()}`.slice(0, 14),
    academicEmail: `s${n}-${crypto.randomUUID().slice(0, 6)}@uni.test`,
    firstName: 'Test',
    lastName: `Student${n}`,
  });
  const existing = row(0);
  await Student.create(existing);
  const docs = [row(1), { ...row(2), universityId: existing.universityId }, row(3)];
  await assert.rejects(insertStudentsAtomically(docs));
  assert.equal(await Student.countDocuments({ firstName: 'Test' }), 1, 'only the pre-existing row remains');
});

dbTest('job lease lets only one instance hold a job at a time', async (t) => {
  await mongoose.connect(MONGO_TEST_URI);
  t.after(() => mongoose.disconnect());
  const JobLock = require('../src/models/JobLock');
  const name = `lease-${crypto.randomUUID()}`;
  const now = new Date();
  const take = (owner) => JobLock.findOneAndUpdate(
    { name, $or: [{ lockedUntil: { $lte: now } }, { lockedUntil: null }] },
    { $set: { owner, lockedUntil: new Date(now.getTime() + 60_000) } },
    { upsert: true, new: true }
  ).then(() => true, (err) => (err.code === 11000 ? false : Promise.reject(err)));
  assert.equal(await take('A'), true);
  assert.equal(await take('B'), false, 'second instance is refused while the lease is held');
  await JobLock.deleteOne({ name });
});
