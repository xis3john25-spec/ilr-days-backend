// API tests with an in-memory store and locally signed tokens (no database needed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT, generateKeyPair } from 'jose';
import { createApp } from '../src/app.js';
import { firebaseVerifier } from '../src/auth.js';

const { publicKey, privateKey } = await generateKeyPair('RS256');
const other = await generateKeyPair('RS256');

function token(uid, { provider = 'google.com', project = 'ilr-days', key = privateKey, expires = '1h' } = {}) {
  return new SignJWT({ firebase: { sign_in_provider: provider } })
    .setProtectedHeader({ alg: 'RS256' })
    .setSubject(uid)
    .setAudience(project)
    .setIssuer(`https://securetoken.google.com/${project}`)
    .setIssuedAt()
    .setExpirationTime(expires)
    .sign(key);
}

function memoryStore() {
  const docs = new Map();
  return {
    get: async (uid) => docs.get(uid) || { revision: 0, data: null },
    save: async (uid, data, base) => {
      if ((docs.get(uid)?.revision || 0) !== base) return null;
      docs.set(uid, { revision: base + 1, data });
      return base + 1;
    },
    remove: async (uid) => { docs.delete(uid); },
  };
}

const sample = {
  profile: { name: '', fullName: '', routeId: 'skilled', startDate: '2024-01-01' },
  onboarded: true,
  trips: [{ id: 't1', countryCode: 'FR', leave: '2026-01-01', back: '2026-01-10', reason: 'Holiday', notes: '', source: 'manual' }],
};

function memoryPreferences() {
  const docs = new Map();
  return {
    docs,
    setLanguage: async (uid, language) => { docs.set(uid, language); },
    remove: async (uid) => { docs.delete(uid); },
  };
}
const preferences = memoryPreferences();

async function start(t) {
  const server = createApp({ store: memoryStore(), verify: firebaseVerifier('ilr-days', publicKey), limit: 1000, preferences }).listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  return async (method, path, auth, body) => {
    const res = await fetch(url + path, {
      method,
      headers: { ...(auth ? { Authorization: `Bearer ${auth}` } : {}), 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : body && JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  };
}

test('saves the language of a signed-in user, and forgets it with the account', async (t) => {
  const call = await start(t);
  const me = await token('lang-user');
  assert.equal((await call('PUT', '/api/me/language', null, { language: 'pa' })).status, 401);
  assert.equal((await call('PUT', '/api/me/language', me, { language: 'xx' })).status, 400);
  assert.equal((await call('PUT', '/api/me/language', me, { language: 'pa' })).status, 204);
  assert.equal(preferences.docs.get('lang-user'), 'pa');
  assert.equal((await call('DELETE', '/api/me/data', me)).status, 204);
  assert.equal(preferences.docs.has('lang-user'), false);
});

test('rejects missing, forged, expired, wrong-project and guest tokens', async (t) => {
  const call = await start(t);
  assert.equal((await call('GET', '/api/me/data')).status, 401);
  assert.equal((await call('GET', '/api/me/data', 'rubbish')).status, 401);
  assert.equal((await call('GET', '/api/me/data', await token('a', { key: other.privateKey }))).status, 401);
  assert.equal((await call('GET', '/api/me/data', await token('a', { project: 'another-app' }))).status, 401);
  assert.equal((await call('GET', '/api/me/data', await token('a', { expires: Math.floor(Date.now() / 1000) - 60 }))).status, 401);
  assert.equal((await call('GET', '/api/me/data', await token('a', { provider: 'anonymous' }))).status, 403);
});

test('saves, reads, blocks stale writes and deletes', async (t) => {
  const call = await start(t);
  const me = await token('a');
  assert.deepEqual((await call('GET', '/api/me/data', me)).body, { revision: 0, data: null });
  assert.deepEqual((await call('PUT', '/api/me/data', me, { baseRevision: 0, data: sample })).body, { revision: 1 });
  assert.deepEqual((await call('GET', '/api/me/data', me)).body, { revision: 1, data: sample });
  assert.equal((await call('PUT', '/api/me/data', me, { baseRevision: 0, data: sample })).status, 409);
  assert.equal((await call('DELETE', '/api/me/data', me)).status, 204);
  assert.equal((await call('GET', '/api/me/data', me)).body.data, null);
});

test('users cannot see each other', async (t) => {
  const call = await start(t);
  await call('PUT', '/api/me/data', await token('a'), { baseRevision: 0, data: sample });
  assert.equal((await call('GET', '/api/me/data', await token('b'))).body.data, null);
});

test('rejects bad data and drops unknown fields', async (t) => {
  const call = await start(t);
  const me = await token('a');
  const bad = { ...sample, trips: [{ ...sample.trips[0], leave: '2026-02-30' }] };
  assert.equal((await call('PUT', '/api/me/data', me, { baseRevision: 0, data: bad })).status, 400);
  assert.equal((await call('PUT', '/api/me/data', me, { baseRevision: 0 })).status, 400);
  assert.equal((await call('PUT', '/api/me/data', me, '{not json')).status, 400);
  await call('PUT', '/api/me/data', me, { baseRevision: 0, data: { ...sample, admin: true } });
  assert.equal('admin' in (await call('GET', '/api/me/data', me)).body.data, false);
});

test('serves the account deletion page', async (t) => {
  const call = await start(t);
  const res = await call('GET', '/delete-account');
  assert.equal(res.status, 200);
  assert.match(res.body, /Delete account/);
});
