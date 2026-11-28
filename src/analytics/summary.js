// Builds everything the admin dashboard shows.
import { decodeKey } from './record.js';
import { AI_CHANNELS } from './webSpec.js';

const num = (n) => (typeof n === 'number' ? n : 0);
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);
const money = (n) => Math.round(n * 100) / 100;

export const CHANNEL_LABELS = {
  chatgpt: 'ChatGPT', perplexity: 'Perplexity', gemini: 'Gemini', claude: 'Claude', copilot: 'Copilot',
  other_ai: 'Other AI assistants', google: 'Google', bing: 'Bing', other_search: 'Other search',
  reddit: 'Reddit', instagram: 'Instagram', social: 'Other social', other: 'Other websites', direct: 'Direct or unknown',
};

const FEATURES = [
  ['trip_added', 'Added a trip'], ['trip_edited', 'Edited a trip'], ['trip_deleted', 'Deleted a trip'],
  ['trip_simulated', 'Used the trip simulator'], ['newrules_viewed', 'Viewed old vs new rules'],
  ['export_done', 'Exported travel history'], ['reminders_changed', 'Changed reminders'],
  ['notification_opened', 'Opened a reminder'], ['legal_link_tapped', 'Opened terms or privacy'],
  ['language_changed', 'Changed the app language'], ['support_tapped', 'Tapped feedback or support'],
  ['sign_out', 'Signed out'], ['account_deleted', 'Deleted their account'],
];

// { value: count } to a sorted [{ key, count }] list.
const rank = (obj, limit = 20) => Object.entries(obj || {})
  .map(([key, count]) => ({ key: decodeKey(key), count }))
  .sort((a, b) => b.count - a.count)
  .slice(0, limit);

function tally(values, limit = 20) {
  const counts = {};
  for (const v of values) {
    const key = v || 'unknown';
    counts[key] = (counts[key] || 0) + 1;
  }
  return rank(counts, limit);
}

function merge(target, source) {
  for (const [key, value] of Object.entries(source || {})) {
    if (value && typeof value === 'object') merge((target[key] ??= {}), value);
    else target[key] = (target[key] || 0) + value;
  }
  return target;
}

export const envList = (env) => (env === 'all' ? ['prod', 'dev'] : [env === 'dev' ? 'dev' : 'prod']);

export async function buildSummary({ store, tools, subscriberCounts }, { days = 30, env = 'prod' } = {}, now = Date.now()) {
  const length = Math.min(Math.max(parseInt(days, 10) || 30, 1), 365);
  // Always load at least 7 days, so "last 7 days" is right on short ranges.
  const loaded = tools.lastDays(Math.max(length, 7), now);
  const dayList = loaded.slice(-length);
  const from = dayList[0];
  const wide = loaded[0];
  const envs = envList(env);

  const [appDocs, webDocs, actives, installTotal, installs, uniques, surveys, payments, subscribers] = await Promise.all([
    store.stats('app', wide, envs),
    store.stats('web', wide, envs),
    store.actives(wide, envs),
    store.countInstalls(envs),
    store.installs(Date.parse(`${wide}T00:00:00Z`) - 86400000, envs),
    store.uniqueUsers(from, envs),
    store.surveys(from, envs),
    store.payments(wide, envs),
    subscriberCounts ? subscriberCounts(envs).catch(() => null) : null,
  ]);

  const blank = () => ({ counts: {}, dims: {} });
  const app = Object.fromEntries(loaded.map((d) => [d, blank()]));
  const web = Object.fromEntries(loaded.map((d) => [d, blank()]));
  for (const doc of appDocs) if (app[doc.day]) merge(app[doc.day], { counts: doc.counts, dims: doc.dims });
  for (const doc of webDocs) if (web[doc.day]) merge(web[doc.day], { counts: doc.counts, dims: doc.dims });

  const activeByDay = {};
  for (const a of actives) (activeByDay[a.day] ??= new Set()).add(a.installId);

  const SALES = ['INITIAL_PURCHASE', 'RENEWAL', 'NON_RENEWING_PURCHASE'];
  const isTrial = (p) => p.type === 'INITIAL_PURCHASE' && p.periodType === 'TRIAL';
  const isSale = (p) => SALES.includes(p.type) && !isTrial(p);
  // Sales count in full; a refund arrives as a cancellation with a negative price.
  const revenueOf = (p) => (SALES.includes(p.type) ? p.priceUsd : Math.min(p.priceUsd, 0));

  const row = (day) => {
    const a = app[day];
    const w = web[day];
    const channels = w.dims.web_visit?.channel || {};
    const signs = a.dims.sign_in || {};
    const paid = payments.filter((p) => p.day === day);
    return {
      day,
      newUsers: num(a.counts.new_install),
      activeUsers: activeByDay[day]?.size || 0,
      signups: num(signs.new?.yes),
      guests: num(signs.method?.guest),
      appOpens: num(a.counts.app_open),
      tripsAdded: num(a.counts.trip_added),
      paywallViews: num(a.counts.paywall_viewed),
      checkoutCancels: num(a.counts.purchase_cancelled),
      trials: paid.filter(isTrial).length,
      sales: paid.filter(isSale).length,
      revenueUsd: money(paid.reduce((s, p) => s + revenueOf(p), 0)),
      webVisitors: num(w.counts.unique_web_visit),
      webVisits: num(w.counts.web_visit),
      pageViews: num(w.counts.page_view),
      calculatorUsers: num(w.counts.unique_calculator_used),
      storeClicks: num(w.counts.store_click),
      aiVisits: AI_CHANNELS.reduce((s, c) => s + num(channels[c]), 0),
      chatgptVisits: num(channels.chatgpt),
      chatgptFetches: num(w.dims.bot_hit?.bot?.['chatgpt-user']),
      aiAnswerFetches: num(w.dims.bot_hit?.kind?.answer),
    };
  };

  const allRows = loaded.map(row);
  const daily = allRows.slice(-length);
  const sum = (rows, key) => money(rows.reduce((s, r) => s + r[key], 0));
  const today = allRows.at(-1);
  const yesterday = allRows.at(-2);
  const week = allRows.slice(-7);
  const activeAcross = (dayKeys) => new Set(dayKeys.flatMap((d) => [...(activeByDay[d] || [])])).size;

  const headline = [
    ['newUsers', 'New users'], ['activeUsers', 'Active users'], ['signups', 'Sign ups (Apple or Google)'], ['guests', 'Chose guest'],
    ['paywallViews', 'Paywall views'], ['checkoutCancels', 'Payments cancelled'], ['trials', 'Trials started'], ['sales', 'Sales'], ['revenueUsd', 'Revenue (USD)'],
    ['webVisitors', 'Website visitors'], ['aiVisits', 'Visits from AI assistants'], ['chatgptVisits', 'Visits from ChatGPT'], ['chatgptFetches', 'Pages ChatGPT read to answer'],
  ].map(([key, label]) => ({
    key,
    label,
    today: today[key],
    yesterday: yesterday[key],
    // Active users are people, so days are not added together.
    last7: key === 'activeUsers' ? activeAcross(week.map((r) => r.day)) : sum(week, key),
    range: key === 'activeUsers' ? activeAcross(dayList) : sum(daily, key),
  }));

  const total = blank();
  const webTotal = blank();
  for (const d of dayList) {
    merge(total, app[d]);
    merge(webTotal, web[d]);
  }
  const dim = (name, key) => rank(total.dims[name]?.[key]);
  const webDim = (name, key, limit) => rank(webTotal.dims[name]?.[key], limit);

  const inRange = installs.filter((i) => i.lastDay >= from);
  const step = (label, users) => ({ label, users });
  const onboardingSteps = total.dims.onboarding_step?.step ? [
    ['welcome', 'Welcome'], ['route', 'Visa route'], ['start_date', 'Start date'], ['past_trips', 'Past trips'], ['privacy', 'Privacy'],
  ] : [];

  const visits = num(webTotal.counts.web_visit);
  const channelCounts = webTotal.dims.web_visit?.channel || {};
  const aiVisits = AI_CHANNELS.reduce((s, c) => s + num(channelCounts[c]), 0);
  const botPages = webTotal.dims.bot_hit?.page || {};
  const rangePayments = payments.filter((p) => p.day >= from);

  return {
    generatedAt: new Date(now).toISOString(),
    range: { days: length, from, to: dayList.at(-1), env, timeZone: tools.timeZone },
    headline,
    daily,
    users: {
      allTime: installTotal,
      active: activeAcross(dayList),
      countries: tally(inRange.map((i) => i.country)),
      cities: tally(inRange.filter((i) => i.city).map((i) => `${i.city}, ${i.country || '?'}`), 20),
      routes: tally(inRange.map((i) => i.traits?.route)),
      premium: tally(inRange.map((i) => i.traits?.premium)),
      signIn: tally(inRange.map((i) => i.traits?.signin ?? i.traits?.signIn)),
      trips: tally(inRange.map((i) => i.traits?.trips)),
      appVersions: tally(inRange.map((i) => i.appVersion), 10),
      osVersions: tally(inRange.map((i) => i.osVersion), 10),
      appLanguages: tally(inRange.map((i) => i.traits?.language), 25),
      languages: tally(inRange.map((i) => i.locale), 12),
    },
    retention: retention(installs, actives, from, tools, now),
    features: FEATURES.map(([event, label]) => ({ event, label, users: uniques[event] || 0, times: num(total.counts[event]) })),
    screens: dim('screen_view', 'screen'),
    onboarding: [
      step('Opened the app first time', uniques.first_open || 0),
      ...onboardingSteps.map(([key, label]) => step(`Saw: ${label}`, num(total.dims.onboarding_step.step[key]))),
      step('Finished onboarding', uniques.onboarding_completed || 0),
    ],
    paywall: {
      funnel: [
        step('Saw the paywall', uniques.paywall_viewed || 0),
        step('Picked a plan', uniques.plan_selected || 0),
        step('Started payment', uniques.purchase_started || 0),
        step('Bought or started trial', uniques.purchase_succeeded || 0),
      ],
      closed: num(total.counts.paywall_closed),
      cancelled: num(total.counts.purchase_cancelled),
      failed: num(total.counts.purchase_failed),
      restores: num(total.counts.restore_tapped),
      sources: dim('paywall_viewed', 'source'),
      plansSelected: dim('plan_selected', 'plan'),
      plansBought: dim('purchase_succeeded', 'plan'),
      cancelledPlans: dim('purchase_cancelled', 'plan'),
      failures: dim('purchase_failed', 'reason'),
      restoreResults: dim('restore_result', 'result'),
    },
    survey: {
      shown: num(total.counts.survey_shown),
      skipped: num(total.counts.survey_skipped),
      total: surveys.length,
      reasons: tally(surveys.map((s) => s.reason)),
      needs: tally(surveys.filter((s) => s.need).map((s) => s.need)),
      answers: surveys.slice(0, 100).map(({ day, reason, need, comment, plan, price, country, source }) => ({ day, reason, need, comment, plan, price, country, source })),
    },
    money: {
      subscribers,
      revenueUsd: money(rangePayments.reduce((s, p) => s + revenueOf(p), 0)),
      trials: rangePayments.filter(isTrial).length,
      trialConversions: rangePayments.filter((p) => p.trialConversion).length,
      sales: rangePayments.filter(isSale).length,
      events: tally(rangePayments.map((p) => p.type)),
      cancelReasons: tally(rangePayments.filter((p) => ['CANCELLATION', 'EXPIRATION'].includes(p.type) && p.cancelReason).map((p) => p.cancelReason)),
      recent: rangePayments.slice(0, 50).map(({ day, type, productId, periodType, price, currency, country, cancelReason }) => ({ day, type, productId, periodType, price, currency, country, cancelReason })),
    },
    breakdowns: {
      signInMethods: dim('sign_in', 'method'),
      signInFailures: dim('sign_in_failed', 'method'),
      tripSources: dim('trip_added', 'source'),
      tripLengths: dim('trip_added', 'bucket'),
      simulatorResults: dim('trip_simulated', 'result'),
      exportFormats: dim('export_done', 'format'),
      reminders: dim('reminders_changed', 'value'),
      notificationsOpened: dim('notification_opened', 'kind'),
      legalLinks: dim('legal_link_tapped', 'kind'),
      deletions: dim('account_deleted', 'method'),
    },
    web: {
      visits,
      visitors: sum(daily, 'webVisitors'),
      pageViews: num(webTotal.counts.page_view),
      calculatorUsers: sum(daily, 'calculatorUsers'),
      storeClicks: num(webTotal.counts.store_click),
      channels: Object.entries(channelCounts)
        .map(([key, count]) => ({ key, label: CHANNEL_LABELS[key] || key, ai: AI_CHANNELS.includes(key), count, share: pct(count, visits) }))
        .sort((a, b) => b.count - a.count),
      sources: webDim('web_visit', 'source'),
      countries: webDim('web_visit', 'country'),
      landingPages: webDim('web_visit', 'landing'),
      pages: webDim('page_view', 'page'),
      calculatorChannels: webDim('calculator_used', 'channel'),
      storeClickChannels: webDim('store_click', 'channel'),
    },
    ai: {
      visits: aiVisits,
      share: pct(aiVisits, visits),
      chatgptVisits: num(channelCounts.chatgpt),
      answerFetches: num(webTotal.dims.bot_hit?.kind?.answer),
      searchFetches: num(webTotal.dims.bot_hit?.kind?.search),
      trainingFetches: num(webTotal.dims.bot_hit?.kind?.train),
      bots: webDim('bot_hit', 'bot'),
      answerPages: rank(Object.fromEntries(Object.entries(botPages).filter(([k]) => k.startsWith('answer~')).map(([k, v]) => [k.slice(7), v]))),
      landingPages: rank(webTotal.dims.web_visit?.ai_landing).map(({ key, count }) => {
        const [channel, page] = key.split('~');
        return { channel: CHANNEL_LABELS[channel] || channel, page, count };
      }),
    },
  };
}

// Of the people who first opened on day D, how many came back the next day / a week later.
function retention(installs, actives, from, tools, now) {
  const today = tools.dayKey(now);
  const seen = new Set(actives.map((a) => `${a.installId}|${a.day}`));
  const cohort = installs.filter((i) => i.firstDay >= from);
  const measure = (k) => {
    const old = cohort.filter((i) => tools.addDays(i.firstDay, k) < today);
    const back = old.filter((i) => seen.has(`${i.id}|${tools.addDays(i.firstDay, k)}`)).length;
    return old.length ? { rate: pct(back, old.length), returned: back, eligible: old.length } : null;
  };
  return { day1: measure(1), day7: measure(7) };
}

// Latest users, newest first.
export async function recentUsers({ store }, { env = 'prod', limit = 60 } = {}) {
  const list = await store.installs(0, envList(env), Math.min(Math.max(parseInt(limit, 10) || 60, 1), 200));
  return list.map(({ id, firstSeen, lastSeen, country, city, platform, osVersion, appVersion, locale, traits }) => ({
    id, firstSeen, lastSeen, country, city, platform, osVersion, appVersion, locale, traits,
  }));
}
