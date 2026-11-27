// Premium rules and webhook tests, using an in-memory database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { premiumService } from '../src/premium/service.js';

const DAY = 86400000;
const YEARLY = 'ilrdays_premium_yearly';
const LIFETIME = 'ilrdays_premium_lifetime';
let clock = Date.now() - 100000;

function memory() {
  const docs = new Map();
  return {
    docs,
    find: async (ids) => ids.filter((id) => docs.has(id)).map((id) => ({ id, ...structuredClone(docs.get(id)) })),
    save: async (id, { products, status }, version) => {
      if ((docs.get(id)?.version || 0) !== version) return false;
      docs.set(id, structuredClone({ products, status, version: version + 1 }));
      return true;
    },
    remove: async (ids) => ids.forEach((id) => docs.delete(id)),
  };
}

// A webhook event; each one is newer than the last unless `at` is given.
function event(type, { user = 'u1', product = YEARLY, expires = 3, period = 'NORMAL', at, ...rest } = {}) {
  clock += 1000;
  return {
    id: `e${clock}`, type, app_user_id: user, original_app_user_id: user, aliases: [user],
    product_id: product, entitlement_ids: ['premium'], period_type: period,
    expiration_at_ms: expires === null ? null : Date.now() + expires * DAY,
    event_timestamp_ms: at || clock, environment: 'SANDBOX', store: 'APP_STORE', ...rest,
  };
}

async function run(...events) {
  const db = memory();
  const service = premiumService(db);
  for (const e of events) await service.handleEvent(e);
  return { db, service, status: await service.status(events.at(-1)?.app_user_id || 'u1') };
}

const trialStart = () => event('INITIAL_PURCHASE', { period: 'TRIAL' });

test('a normal user is not premium and is recorded', async () => {
  const db = memory();
  assert.equal((await premiumService(db).status('free')).premium, false);
  assert.equal(db.docs.get('free').status.state, 'none');
});

test('trial, cancel trial, resume, convert', async () => {
  assert.equal((await run(trialStart())).status.state, 'trial');
  const cancelled = await run(trialStart(), event('CANCELLATION', { period: 'TRIAL', cancel_reason: 'UNSUBSCRIBE' }));
  assert.deepEqual([cancelled.status.premium, cancelled.status.state], [true, 'cancelled'], 'keeps access until the trial ends');
  const resumed = await run(trialStart(), event('CANCELLATION', { period: 'TRIAL' }), event('UNCANCELLATION', { period: 'TRIAL' }));
  assert.equal(resumed.status.state, 'trial');
  assert.equal((await run(trialStart(), event('RENEWAL', { expires: 365 }))).status.state, 'active');
});

test('expiry removes access, even if the webhook is missed', async () => {
  const done = await run(trialStart(), event('EXPIRATION', { expires: -0.01 }));
  assert.deepEqual([done.status.premium, done.status.state], [false, 'expired']);
  assert.equal((await run(event('INITIAL_PURCHASE', { expires: -1 }))).status.premium, false);
});

test('payment failure keeps access during the grace period only', async () => {
  const grace = await run(event('INITIAL_PURCHASE', { expires: -0.5 }), event('BILLING_ISSUE', { expires: -0.5, grace_period_expiration_at_ms: Date.now() + 5 * DAY }));
  assert.deepEqual([grace.status.premium, grace.status.state], [true, 'billing_issue']);
  const none = await run(event('INITIAL_PURCHASE', { expires: -0.5 }), event('BILLING_ISSUE', { expires: -0.5 }));
  assert.equal(none.status.premium, false);
});

test('lifetime survives a yearly expiry; refunds remove it; reversal restores it', async () => {
  const buy = () => event('NON_RENEWING_PURCHASE', { product: LIFETIME, expires: null });
  assert.equal((await run(buy())).status.state, 'lifetime');
  assert.equal((await run(trialStart(), buy(), event('EXPIRATION', { expires: -1 }))).status.state, 'lifetime');
  const refund = () => event('CANCELLATION', { product: LIFETIME, expires: null, cancel_reason: 'CUSTOMER_SUPPORT' });
  assert.deepEqual(Object.values((await run(buy(), refund())).status).slice(0, 2), [false, 'refunded']);
  assert.equal((await run(buy(), refund(), event('REFUND_REVERSED', { product: LIFETIME, expires: null }))).status.state, 'lifetime');
});

test('refunded subscription ends at once', async () => {
  const r = await run(event('INITIAL_PURCHASE', { expires: 300 }), event('CANCELLATION', { expires: -0.001, cancel_reason: 'CUSTOMER_SUPPORT' }));
  assert.equal(r.status.premium, false);
});

test('late and duplicate events cannot undo newer ones', async () => {
  const old = event('INITIAL_PURCHASE', { expires: 2 });
  const expired = event('EXPIRATION', { expires: -0.01 });
  assert.equal((await run(old, expired, old, expired)).status.premium, false);
  const renewal = event('RENEWAL', { expires: 365 });
  assert.equal((await run(renewal, event('EXPIRATION', { expires: -1, at: renewal.event_timestamp_ms - 500 }))).status.premium, true);
});

test('guest purchase moves to the account; transfer moves ownership', async () => {
  const anon = '$RCAnonymousID:abc';
  const db = memory();
  const service = premiumService(db);
  await service.handleEvent(event('INITIAL_PURCHASE', { user: anon }));
  assert.equal(db.docs.has(anon), true);
  await service.handleEvent(event('RENEWAL', { user: anon, aliases: [anon, 'uid9'] }));
  assert.deepEqual([db.docs.has(anon), (await service.status('uid9')).premium], [false, true]);
  await service.handleEvent({ type: 'TRANSFER', transferred_from: ['uid9'], transferred_to: ['uid10'] });
  assert.deepEqual([(await service.status('uid10')).premium, db.docs.has('uid9')], [true, false]);
});

test('uses RevenueCat as the truth when a secret key is set', async () => {
  const subscriber = { subscriptions: {}, non_subscriptions: { [LIFETIME]: [{ store: 'app_store', is_sandbox: true }] } };
  const service = premiumService(memory(), async () => subscriber);
  assert.equal((await service.refresh('x')).state, 'lifetime');
  const down = premiumService(memory(), async () => { throw new Error('offline'); });
  await down.handleEvent(event('INITIAL_PURCHASE'));
  assert.equal((await down.status('u1')).premium, true, 'falls back to the event');
});

test('test events and other products are ignored', async () => {
  const r = await run({ type: 'TEST', app_user_id: 'u1' }, event('INITIAL_PURCHASE', { product: 'other', entitlement_ids: [] }));
  assert.equal(r.status.premium, false);
});

test('webhook needs the secret; users read only their own status', async (t) => {
  const premium = premiumService(memory());
  const store = { get: async () => ({}), save: async () => 1, remove: async () => {} };
  const verify = async (token) => ({ uid: token, provider: token === 'guest' ? 'anonymous' : 'apple.com' });
  const server = createApp({ store, verify, premium, webhookAuth: 'test-secret' }).listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const call = async (method, path, auth, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: { ...(auth ? { Authorization: auth } : {}), 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  const body = { api_version: '1.0', event: event('INITIAL_PURCHASE', { user: 'buyer', period: 'TRIAL' }) };
  assert.equal((await call('POST', '/api/webhooks/revenuecat', null, body)).status, 401);
  assert.equal((await call('POST', '/api/webhooks/revenuecat', 'wrong', body)).status, 401);
  assert.equal((await call('POST', '/api/webhooks/revenuecat', 'test-secret', {})).status, 400);
  assert.equal((await call('POST', '/api/webhooks/revenuecat', 'Bearer test-secret', body)).status, 200);
  assert.equal((await call('GET', '/api/me/premium', 'Bearer buyer')).body.state, 'trial');
  assert.equal((await call('GET', '/api/me/premium', 'Bearer someone')).body.premium, false);
  assert.equal((await call('GET', '/api/me/premium', 'Bearer guest')).status, 403);
  assert.equal((await call('DELETE', '/api/me/data', 'Bearer buyer')).status, 204);
  assert.equal((await call('GET', '/api/me/premium', 'Bearer buyer')).body.premium, false);
});

test('webhook is closed until a secret is configured', async (t) => {
  const server = createApp({ store: {}, verify: async () => ({}), premium: premiumService(memory()) }).listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/webhooks/revenuecat`, { method: 'POST' });
  assert.equal(res.status, 503);
});
