// Runs the analytics and admin endpoints on this computer with made-up data, so
// you can look at the dashboard without a database. Nothing is saved.
//   npm run demo      then open the website's /admin/analytics (username john, password 1)
import { createApp } from '../src/app.js';
import { memoryAnalytics } from '../src/analytics/memoryStore.js';
import { dayTools } from '../src/analytics/days.js';
import { adminAuth } from '../src/admin/auth.js';
import { recorder } from '../src/analytics/record.js';

const store = memoryAnalytics();
const tools = dayTools('Asia/Kolkata');
const record = recorder(store, tools);
let seed = 11;
const rand = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
const pick = (list) => list[rand(list.length)];
const chance = (percent) => rand(100) < percent;

const DAY = 86400000;
const places = [['GB', 'London'], ['GB', 'London'], ['GB', 'Manchester'], ['GB', 'Birmingham'], ['GB', 'Leeds'], ['IN', 'Mohali'], ['HK', 'Hong Kong'], ['NG', 'Lagos'], ['PK', 'Lahore']];

for (let i = 0; i < 260; i += 1) {
  const age = rand(30);
  const [country, city] = pick(places);
  const method = pick(['guest', 'guest', 'apple', 'google']);
  const base = {
    installId: `demo-install-${1000 + i}`, env: 'prod', platform: 'ios', osVersion: pick(['26.2', '26.1', '18.7']),
    appVersion: '1.0.0', locale: pick(['en-GB', 'en-GB', 'pa-IN', 'zh-HK']),
    traits: { premium: chance(8) ? 'yearly' : 'free', signin: method, route: pick(['skilled', 'skilled', 'spouse', 'bno', 'talent']), trips: pick(['0', '1-3', '4-10']) },
  };
  const visits = [age, ...(chance(45) && age > 0 ? [age - 1] : []), ...(chance(20) && age > 7 ? [age - 7] : []), ...(chance(15) ? [0] : [])];
  for (const [n, ago] of visits.entries()) {
    const ts = Date.now() - ago * DAY - rand(3600000);
    const events = [['app_open'], ['screen_view', { screen: pick(['home', 'home', 'trips', 'simulate', 'timeline', 'more']) }]];
    if (n === 0) {
      events.push(['first_open'], ['sign_in', { method, new: method === 'guest' ? 'no' : 'yes' }]);
      for (const step of ['welcome', 'route', 'start_date', 'past_trips', 'privacy']) { events.push(['onboarding_step', { step }]); if (chance(7)) break; }
      if (chance(80)) events.push(['onboarding_completed', { route: base.traits.route }]);
    }
    if (chance(55)) events.push(['trip_added', { source: pick(['manual', 'onboarding']), bucket: pick(['1-7', '8-30', '31-90']) }]);
    if (chance(20)) events.push(['trip_simulated', { result: pick(['safe', 'safe', 'watch', 'over']) }]);
    if (chance(8)) events.push(['export_done', { format: pick(['pdf', 'csv', 'copy']) }]);
    if (chance(35)) {
      events.push(['paywall_viewed', { source: pick(['onboarding', 'simulate', 'more', 'home']) }]);
      if (chance(35)) {
        const plan = pick(['yearly', 'yearly', 'lifetime']);
        events.push(['plan_selected', { plan }], ['purchase_started', { plan }]);
        if (chance(35)) events.push(['purchase_succeeded', { plan }]);
        else {
          events.push(['purchase_cancelled', { plan }], ['survey_shown']);
          if (chance(70)) {
            await record.survey({
              ...base, attemptId: `demo-${i}-${n}`, reason: pick(['too_expensive', 'too_expensive', 'not_sure', 'want_trial', 'one_time', 'missing_feature']),
              need: pick(['count_days', 'plan_trips', 'export_history']), plan, price: plan === 'yearly' ? '£14.99' : '£24.99',
              comment: chance(30) ? pick(['I only need it near my application.', 'A longer trial would help.', 'Not sure the dates are right yet.']) : undefined,
            }, { country }, ts);
          }
        }
      } else events.push(['paywall_closed']);
    }
    await record.app({ ...base, events: events.map(([name, props = {}]) => ({ name, props, ts })) }, { country, city }, ts);
  }
}

for (let i = 0; i < 900; i += 1) {
  const ts = Date.now() - rand(30) * DAY - rand(3600000);
  const channel = pick(['chatgpt', 'chatgpt', 'chatgpt', 'google', 'google', 'google', 'bing', 'direct', 'reddit', 'perplexity', 'gemini']);
  const page = pick(['/', '/', '/calculator', '/calculator', '/guides/180-day-rule', '/guides/earned-settlement', '/pricing']);
  const web = (name, at = page) => record.web({ name, visitorId: `demo-web-${rand(600)}-aaaa`, env: 'prod', channel, source: channel === 'direct' ? 'direct' : `${channel}.com`, page: at, landing: page }, { country: pick(places)[0] }, ts);
  await web('web_visit');
  await web('page_view');
  if (chance(30)) await web('calculator_used', '/calculator');
  if (chance(9)) await web('store_click');
}
for (let i = 0; i < 400; i += 1) {
  const [bot, kind] = pick([['chatgpt-user', 'answer'], ['chatgpt-user', 'answer'], ['oai-searchbot', 'search'], ['gptbot', 'train'], ['perplexity-user', 'answer'], ['claudebot', 'train'], ['bingbot', 'search']]);
  await record.bot({ bot, kind, env: 'prod', page: pick(['/guides/180-day-rule', '/calculator', '/guides/citizenship-absence-limit', '/']) }, Date.now() - rand(30) * DAY);
}
for (let i = 0; i < 40; i += 1) {
  const trial = chance(50);
  const lifetime = !trial && chance(35);
  await record.payment({
    id: `demo-pay-${i}`, type: lifetime ? 'NON_RENEWING_PURCHASE' : chance(15) ? 'CANCELLATION' : 'INITIAL_PURCHASE', environment: 'PRODUCTION',
    product_id: lifetime ? 'ilrdays_premium_lifetime' : 'ilrdays_premium_yearly', period_type: trial ? 'TRIAL' : 'NORMAL',
    price: trial ? 0 : lifetime ? 32 : 19, price_in_purchased_currency: trial ? 0 : lifetime ? 24.99 : 14.99, currency: 'GBP', country_code: 'GB',
    cancel_reason: chance(60) ? 'UNSUBSCRIBE' : 'BILLING_ERROR', event_timestamp_ms: Date.now() - rand(30) * DAY,
  });
}

const port = Number(process.env.PORT) || 4000;
createApp({
  store: {}, verify: async () => null,
  analytics: {
    store, tools, auth: adminAuth({ username: 'john', password: '1', secret: 'demo' }), webOrigins: [],
    subscriberCounts: async () => ({ trial: 9, active: 14, cancelled: 3, lifetime: 6, expired: 5 }),
  },
}).listen(port, () => console.log(`DEMO backend with made-up data on http://localhost:${port}  (username john, password 1)`));
