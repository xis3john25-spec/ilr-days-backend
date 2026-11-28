// Analytics, tracking and admin tests, using an in-memory database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { premiumService } from '../src/premium/service.js';
import { memoryAnalytics } from '../src/analytics/memoryStore.js';
import { dayTools } from '../src/analytics/days.js';
import { adminAuth } from '../src/admin/auth.js';
import { classifyBot, classifyChannel, sanitizePath } from '../src/analytics/webSpec.js';
import { toCsv } from '../src/analytics/export.js';

const SITE = 'https://ilr-days.vercel.app';
const PASSWORD = 'a-long-test-password';
const PHONE = 'install-0001-abcd';
const BROWSER = 'Mozilla/5.0 (iPhone) Safari';

function subscriberMemory() {
  const docs = new Map();
  return {
    find: async (ids) => ids.filter((id) => docs.has(id)).map((id) => ({ id, ...docs.get(id) })),
    save: async (id, { products }, version) => { docs.set(id, { products, version: version + 1 }); return true; },
    remove: async (ids) => ids.forEach((id) => docs.delete(id)),
  };
}

async function start(t, { live = false, password = PASSWORD } = {}) {
  const store = memoryAnalytics();
  const auth = adminAuth({ username: 'john', password, secret: 'test', live });
  const server = createApp({
    store: {}, verify: async () => null, premium: premiumService(subscriberMemory()), webhookAuth: 'hook',
    analytics: { store, tools: dayTools('UTC'), auth, webOrigins: [SITE], subscriberCounts: async () => ({ trial: 1 }) },
  }).listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, { body, token, headers = {} } = {}) => {
    const res = await fetch(url + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'User-Agent': BROWSER, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  };
  const login = async () => (await call('POST', '/admin/login', { body: { username: 'john', password } })).body.token;
  return { call, login, store };
}

const batch = (events, extra = {}) => ({
  installId: PHONE, env: 'prod', platform: 'ios', appVersion: '1.0.0', osVersion: '26.1', locale: 'en-GB',
  traits: { premium: 'free', signIn: 'guest', route: 'skilled' },
  events: events.map(([name, props]) => ({ name, props, ts: Date.now() })),
  ...extra,
});

test('app events are stored, unknown events and free text are dropped', async (t) => {
  const { call, store, login } = await start(t);
  const res = await call('POST', '/v1/events', {
    headers: { 'x-vercel-ip-country': 'GB', 'x-vercel-ip-city': 'Leeds' },
    body: batch([['first_open'], ['app_open'], ['sign_in', { method: 'apple', new: 'yes', email: 'a@b.com' }], ['steal_data', { a: 1 }], ['trip_added', { source: '<script>x</script>', notes: 'secret' }]]),
  });
  assert.equal(res.status, 202);
  assert.equal(res.body.accepted, 4);
  const stored = JSON.stringify(store.db.events);
  assert.ok(!stored.includes('a@b.com') && !stored.includes('secret') && !stored.includes('<script>'));

  const { body } = await call('GET', '/admin/summary?days=7', { token: await login() });
  const head = Object.fromEntries(body.headline.map((h) => [h.key, h.today]));
  assert.deepEqual([head.newUsers, head.activeUsers, head.signups], [1, 1, 1]);
  assert.deepEqual(body.users.countries, [{ key: 'GB', count: 1 }]);
  assert.deepEqual(body.users.cities, [{ key: 'Leeds, GB', count: 1 }]);
  assert.equal(body.money.subscribers.trial, 1);
});

test('the same phone is counted once, and test builds are kept apart', async (t) => {
  const { call, login } = await start(t);
  await call('POST', '/v1/events', { body: batch([['app_open']]) });
  await call('POST', '/v1/events', { body: batch([['app_open']]) });
  await call('POST', '/v1/events', { body: batch([['app_open']], { installId: 'install-dev-00002', env: 'dev' }) });
  const token = await login();
  const prod = (await call('GET', '/admin/summary', { token })).body;
  assert.equal(prod.users.allTime, 1);
  assert.equal(prod.headline.find((h) => h.key === 'newUsers').range, 1);
  assert.equal((await call('GET', '/admin/summary?env=all', { token })).body.users.allTime, 2);
  const users = (await call('GET', '/admin/users', { token })).body.users;
  assert.equal(users.length, 1);
  assert.equal((await call('GET', `/admin/users/${users[0].id}`, { token })).body.events.length, 2);
});

test('bad batches are refused', async (t) => {
  const { call } = await start(t);
  for (const body of [{}, { installId: 'x', events: [{ name: 'app_open' }] }, batch([]), batch([['nope']]), batch(Array(51).fill(['app_open']))]) {
    assert.equal((await call('POST', '/v1/events', { body })).status, 400);
  }
});

test('cancel survey: saved once per attempt, known reasons only', async (t) => {
  const { call, login } = await start(t);
  const survey = { installId: PHONE, attemptId: 'attempt-1', reason: 'too_expensive', need: 'count_days', comment: 'Too much\u0000 for me', plan: 'yearly', env: 'prod' };
  assert.equal((await call('POST', '/v1/survey', { body: survey })).status, 202);
  await call('POST', '/v1/survey', { body: survey });
  assert.equal((await call('POST', '/v1/survey', { body: { ...survey, reason: 'other<script>' } })).status, 400);
  const { body } = await call('GET', '/admin/summary', { token: await login() });
  assert.equal(body.survey.total, 1);
  assert.equal(body.survey.answers[0].comment, 'Too much  for me');
});

test('website visits are split by channel, ChatGPT included', async (t) => {
  const { call, login } = await start(t);
  const web = (name, visitorId, source, page = '/') => call('POST', '/v1/web', { headers: { origin: SITE }, body: { name, visitorId, source, page, env: 'prod' } });
  await web('web_visit', 'visitor-aaaa', 'chatgpt.com', '/guides/180-day-rule');
  await web('web_visit', 'visitor-bbbb', 'www.google.com');
  await web('page_view', 'visitor-aaaa', 'chatgpt.com', '/calculator');
  await web('calculator_used', 'visitor-aaaa', 'chatgpt.com', '/calculator');
  await call('POST', '/v1/web', { headers: { 'User-Agent': 'GPTBot/1.0' }, body: { name: 'web_visit', visitorId: 'visitor-cccc', page: '/' } });
  await call('POST', '/v1/bot', { body: { userAgent: 'Mozilla/5.0; compatible; ChatGPT-User/1.0', page: '/guides/180-day-rule', env: 'prod' } });
  assert.equal((await call('POST', '/v1/bot', { body: { userAgent: BROWSER, page: '/' } })).status, 400);

  const { body } = await call('GET', '/admin/summary', { token: await login() });
  assert.equal(body.web.visitors, 2);
  assert.equal(body.ai.chatgptVisits, 1);
  assert.equal(body.ai.share, 50);
  assert.equal(body.ai.answerFetches, 1);
  assert.deepEqual(body.ai.answerPages, [{ key: '/guides/180-day-rule', count: 1 }]);
  assert.deepEqual(body.ai.landingPages, [{ channel: 'ChatGPT', page: '/guides/180-day-rule', count: 1 }]);
  assert.equal(body.web.calculatorUsers, 1);
});

test('only your own website may use the browser endpoints', async (t) => {
  const { call } = await start(t);
  assert.equal((await call('OPTIONS', '/admin/login', { headers: { origin: 'https://evil.example' } })).status, 403);
  const ok = await call('OPTIONS', '/v1/web', { headers: { origin: SITE } });
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get('access-control-allow-origin'), SITE);
});

test('admin pages need a valid sign-in', async (t) => {
  const { call, login } = await start(t);
  assert.equal((await call('GET', '/admin/summary')).status, 401);
  assert.equal((await call('GET', '/admin/summary', { token: 'abc.def' })).status, 401);
  assert.equal((await call('POST', '/admin/login', { body: { username: 'john', password: 'wrong' } })).status, 401);
  const token = await login();
  assert.equal((await call('GET', '/admin/report.txt', { token })).status, 200);
  assert.equal((await call('GET', '/admin/export.csv', { token })).status, 200);
});

test('the sign-in is renewed on each visit and lasts months', async (t) => {
  const { call, login } = await start(t);
  const token = await login();
  const res = await call('GET', '/admin/summary', { token, headers: { origin: SITE } });
  assert.ok(res.headers.get('x-admin-token'));
  assert.equal(res.headers.get('access-control-expose-headers'), 'X-Admin-Token');
  const auth = adminAuth({ username: 'john', password: PASSWORD, secret: 'test' });
  assert.ok(auth.verify(res.headers.get('x-admin-token'), Date.now() + 170 * 86400000));
  assert.ok(!auth.verify(token, Date.now() + 181 * 86400000));
  assert.ok(!adminAuth({ username: 'john', password: 'another-long-password', secret: 'test' }).verify(token), 'a new password signs everyone out');
});

test('repeated wrong passwords are blocked', async (t) => {
  const { call } = await start(t);
  const statuses = [];
  for (let i = 0; i < 10; i += 1) statuses.push((await call('POST', '/admin/login', { body: { username: 'john', password: 'no' } })).status);
  assert.deepEqual([statuses[0], statuses.at(-1)], [401, 429]);
});

test('a short password works on your computer but never on the live server', async (t) => {
  const local = await start(t, { password: '1' });
  assert.ok(await local.login());
  const live = await start(t, { password: '1', live: true });
  assert.equal((await live.call('POST', '/admin/login', { body: { username: 'john', password: '1' } })).status, 503);
  assert.equal((await live.call('GET', '/admin/summary', { token: await local.login() })).status, 503);
});

test('RevenueCat events feed the money figures once', async (t) => {
  const { call, login, store } = await start(t);
  const event = {
    id: 'evt-1', type: 'INITIAL_PURCHASE', app_user_id: 'u1', product_id: 'ilrdays_premium_yearly', entitlement_ids: ['premium'],
    environment: 'PRODUCTION', period_type: 'NORMAL', price: 19.5, price_in_purchased_currency: 14.99, currency: 'GBP', country_code: 'GB',
    event_timestamp_ms: Date.now(), expiration_at_ms: Date.now() + 86400000,
  };
  for (let i = 0; i < 2; i += 1) assert.equal((await call('POST', '/api/webhooks/revenuecat', { headers: { Authorization: 'hook' }, body: { event } })).status, 200);
  assert.ok(!JSON.stringify([...store.db.payments.values()]).includes('u1'), 'no customer id is kept');
  const { body } = await call('GET', '/admin/summary', { token: await login() });
  assert.deepEqual([body.money.sales, body.money.revenueUsd], [1, 19.5]);
});

test('helpers', () => {
  assert.equal(classifyChannel('chatgpt.com'), 'chatgpt');
  assert.equal(classifyChannel('t.co'), 'social');
  assert.equal(classifyChannel('microsoft.com'), 'other');
  assert.equal(classifyBot('OAI-SearchBot/1.0').kind, 'search');
  assert.equal(sanitizePath('/Pricing/?a=1'), '/pricing');
  assert.equal(sanitizePath('/admin/analytics'), null);
  assert.ok(toCsv({ daily: [{ day: '=1+1', n: -5 }] }).includes("'=1+1,-5"));
  assert.equal(dayTools('Asia/Kolkata').dayKey(Date.parse('2026-11-27T20:00:00Z')), '2026-11-28');
});
