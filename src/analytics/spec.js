// What the app and website are allowed to report. Anything not listed here is
// dropped, so a faked or buggy client cannot fill the database with junk or
// smuggle in free text such as names, emails or travel history.

export const APP_EVENTS = new Set([
  // lifecycle
  'first_open', 'app_open', 'screen_view',
  // onboarding and accounts
  'onboarding_step', 'onboarding_completed', 'sign_in', 'sign_in_failed', 'sign_out', 'account_deleted',
  // features
  'trip_added', 'trip_edited', 'trip_deleted', 'trip_simulated', 'newrules_viewed', 'export_done',
  // paywall and purchases
  'paywall_viewed', 'paywall_closed', 'plan_selected', 'purchase_started', 'purchase_succeeded',
  'purchase_cancelled', 'purchase_failed', 'restore_tapped', 'restore_result',
  'survey_shown', 'survey_answered', 'survey_skipped',
  // reminders and links
  'reminders_changed', 'notification_opened', 'legal_link_tapped', 'language_changed', 'support_tapped',
]);

// Short categorical details that counts are broken down by.
export const DIMENSIONS = ['screen', 'step', 'method', 'new', 'source', 'plan', 'result', 'reason', 'format', 'value', 'kind', 'route', 'bucket'];

// Facts about the install itself, kept on its record.
export const TRAITS = ['premium', 'signIn', 'route', 'trips', 'language'];

export const SURVEY_REASONS = ['too_expensive', 'not_sure', 'want_trial', 'one_time', 'missing_feature', 'not_ready', 'payment_issue', 'other'];
export const SURVEY_NEEDS = ['count_days', 'plan_trips', 'citizenship', 'export_history', 'widgets', 'just_looking', 'other'];

export const MAX_EVENTS_PER_BATCH = 50;
const MAX_PAST_MS = 7 * 24 * 3600 * 1000; // a phone that was offline can send old events
const MAX_FUTURE_MS = 3600 * 1000;

export const sanitizeValue = (v) => String(v).toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 32);
const text = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : undefined);
const installIdOk = (id) => typeof id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(id);

function appDetails(body) {
  return {
    env: body.env === 'dev' ? 'dev' : 'prod',
    platform: ['ios', 'android'].includes(body.platform) ? body.platform : 'other',
    osVersion: text(body.osVersion, 20),
    appVersion: text(body.appVersion, 20),
    locale: text(body.locale, 16)?.replace(/[^A-Za-z0-9_-]/g, ''),
  };
}

// Returns { ok: true, batch } or { ok: false, error }.
export function validateBatch(body, now = Date.now()) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid body' };
  if (!installIdOk(body.installId)) return { ok: false, error: 'Invalid installId' };
  if (!Array.isArray(body.events) || body.events.length === 0) return { ok: false, error: 'No events' };
  if (body.events.length > MAX_EVENTS_PER_BATCH) return { ok: false, error: 'Too many events' };

  const events = [];
  for (const e of body.events) {
    if (!e || typeof e !== 'object' || !APP_EVENTS.has(e.name)) continue;
    let ts = Number(e.ts);
    if (!Number.isFinite(ts) || ts < now - MAX_PAST_MS || ts > now + MAX_FUTURE_MS) ts = now;
    const props = {};
    const src = e.props && typeof e.props === 'object' ? e.props : {};
    for (const key of DIMENSIONS) {
      if (src[key] === undefined || src[key] === null || src[key] === '') continue;
      props[key] = sanitizeValue(src[key]);
    }
    events.push({ name: e.name, ts, props });
  }
  if (!events.length) return { ok: false, error: 'No valid events' };

  const traits = {};
  for (const key of TRAITS) {
    const v = body.traits?.[key];
    if (v !== undefined && v !== null && v !== '') traits[key] = sanitizeValue(v);
  }

  return { ok: true, batch: { installId: body.installId, ...appDetails(body), traits, events } };
}

// The answer to "why did you not buy?".
export function validateSurvey(body) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid body' };
  if (!installIdOk(body.installId)) return { ok: false, error: 'Invalid installId' };
  if (!/^[A-Za-z0-9-]{6,64}$/.test(String(body.attemptId || ''))) return { ok: false, error: 'Invalid attemptId' };
  if (!SURVEY_REASONS.includes(body.reason)) return { ok: false, error: 'Invalid reason' };
  return {
    ok: true,
    survey: {
      installId: body.installId,
      attemptId: body.attemptId,
      reason: body.reason,
      need: SURVEY_NEEDS.includes(body.need) ? body.need : undefined,
      // The one free-text answer. Control characters are removed.
      comment: text(body.comment, 300)?.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim() || undefined,
      plan: ['yearly', 'lifetime'].includes(body.plan) ? body.plan : undefined,
      price: text(body.price, 24),
      source: body.source ? sanitizeValue(body.source) : undefined,
      trialOffered: body.trialOffered === true,
      ...appDetails(body),
    },
  };
}
