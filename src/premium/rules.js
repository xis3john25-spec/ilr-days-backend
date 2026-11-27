// Pure rules: how RevenueCat data changes what a customer owns.
// A record keeps each product separately, so an expired yearly plan can never
// remove a lifetime purchase.
export const PRODUCTS = {
  ilrdays_premium_yearly: 'yearly',
  ilrdays_premium_lifetime: 'lifetime',
};
const ENTITLEMENT = 'premium';
const TEMPORARY = 'temporary_grant';
const DAY = 24 * 60 * 60 * 1000;

const date = (ms) => (typeof ms === 'number' ? new Date(ms) : null);
const iso = (value) => (value ? new Date(value) : null);

// Is this event about ILR Days premium?
function productKey(event) {
  if (event.type === 'TEMPORARY_ENTITLEMENT_GRANT') return TEMPORARY;
  const id = event.product_id;
  if (!id) return null;
  if (PRODUCTS[id] || (event.entitlement_ids || []).includes(ENTITLEMENT)) return id.replaceAll('.', '_');
  return null;
}

// Returns the new product map, or null when the event changes nothing.
export function applyEvent(products, event, now = Date.now()) {
  const key = productKey(event);
  if (!key) return null;
  const before = products[key];
  const at = event.event_timestamp_ms || now;
  // Webhooks can arrive late or twice: never let an older one undo a newer one.
  if (before && before.eventAt > at) return null;

  const expiresAt = date(event.expiration_at_ms);
  const base = {
    ...before,
    productId: event.product_id || key,
    periodType: event.period_type || before?.periodType || 'NORMAL',
    environment: event.environment || before?.environment || null,
    store: event.store || before?.store || null,
    eventAt: at,
  };
  const active = { ...base, revoked: false, billingIssue: false, graceUntil: null };
  let next;

  switch (event.type) {
    case 'INITIAL_PURCHASE':
    case 'RENEWAL':
    case 'UNCANCELLATION':
      if (!expiresAt) return null; // a subscription always has an end date
      next = { ...active, lifetime: false, expiresAt, willRenew: true };
      break;
    case 'NON_RENEWING_PURCHASE':
      next = { ...active, lifetime: !expiresAt, expiresAt, willRenew: false };
      break;
    case 'SUBSCRIPTION_EXTENDED':
      if (!expiresAt) return null;
      next = { ...active, lifetime: false, expiresAt, willRenew: before?.willRenew ?? true };
      break;
    case 'TEMPORARY_ENTITLEMENT_GRANT': // store outage: at most 24 hours
      next = { ...active, lifetime: false, expiresAt: expiresAt || new Date(at + DAY), willRenew: false };
      break;
    case 'REFUND_REVERSED':
      next = { ...active, lifetime: !expiresAt && PRODUCTS[key] === 'lifetime', expiresAt, willRenew: Boolean(expiresAt) };
      break;
    case 'CANCELLATION': {
      const refunded = event.cancel_reason === 'CUSTOMER_SUPPORT';
      // A refund ends access at once unless the store says time is still left.
      const revoked = refunded && (!expiresAt || expiresAt.getTime() <= now);
      next = {
        ...base,
        lifetime: before?.lifetime ?? PRODUCTS[key] === 'lifetime',
        expiresAt: expiresAt || before?.expiresAt || null,
        willRenew: false,
        refunded,
        revoked,
      };
      break;
    }
    case 'BILLING_ISSUE': // not expired yet: keep access, including any grace period
      next = {
        ...base,
        lifetime: false,
        expiresAt: expiresAt || before?.expiresAt || null,
        graceUntil: date(event.grace_period_expiration_at_ms),
        billingIssue: true,
        revoked: before?.revoked ?? false,
        willRenew: before?.willRenew ?? true,
      };
      break;
    case 'EXPIRATION':
      next = { ...base, lifetime: false, expiresAt: expiresAt || new Date(at), graceUntil: null, willRenew: false, revoked: true };
      break;
    default:
      return null; // PRODUCT_CHANGE, TEST and others do not change access
  }
  return { ...products, [key]: next };
}

// Builds the same map from RevenueCat's GET /subscribers answer.
export function fromSubscriber(subscriber, now = Date.now()) {
  const products = {};
  for (const [id, s] of Object.entries(subscriber?.subscriptions || {})) {
    if (!PRODUCTS[id]) continue;
    products[id] = {
      productId: id,
      lifetime: false,
      expiresAt: iso(s.expires_date),
      graceUntil: iso(s.grace_period_expires_date),
      willRenew: !s.unsubscribe_detected_at && !s.refunded_at,
      billingIssue: Boolean(s.billing_issues_detected_at),
      revoked: Boolean(s.refunded_at),
      refunded: Boolean(s.refunded_at),
      periodType: String(s.period_type || 'normal').toUpperCase(),
      environment: s.is_sandbox ? 'SANDBOX' : 'PRODUCTION',
      store: s.store || null,
      eventAt: now,
    };
  }
  for (const [id, purchases] of Object.entries(subscriber?.non_subscriptions || {})) {
    if (PRODUCTS[id] !== 'lifetime' || !purchases.length) continue;
    const last = purchases[purchases.length - 1];
    products[id] = {
      productId: id, lifetime: true, expiresAt: null, graceUntil: null, willRenew: false,
      billingIssue: false, revoked: false, periodType: 'NORMAL',
      environment: last.is_sandbox ? 'SANDBOX' : 'PRODUCTION', store: last.store || null, eventAt: now,
    };
  }
  return products;
}

// Newest information wins for each product.
export function mergeProducts(...maps) {
  const merged = {};
  for (const map of maps) {
    for (const [key, p] of Object.entries(map || {})) {
      if (!merged[key] || p.eventAt >= merged[key].eventAt) merged[key] = p;
    }
  }
  return merged;
}

const until = (p) => Math.max(p.expiresAt ? new Date(p.expiresAt).getTime() : 0, p.graceUntil ? new Date(p.graceUntil).getTime() : 0);
const isActive = (p, now) => !p.revoked && (p.lifetime || until(p) > now);

// The answer to "is this customer premium right now?". Worked out from dates,
// so access ends on time even if an EXPIRATION webhook never arrives.
export function statusOf(products, now = Date.now()) {
  const all = Object.values(products || {});
  const active = all.filter((p) => isActive(p, now));
  const best = active.find((p) => p.lifetime) || active.sort((a, b) => until(b) - until(a))[0];
  if (!best) {
    const last = all.sort((a, b) => b.eventAt - a.eventAt)[0];
    return {
      premium: false,
      state: !last ? 'none' : last.refunded ? 'refunded' : 'expired',
      plan: null, productId: last?.productId || null, expiresAt: null, willRenew: false, trial: false,
    };
  }
  const trial = best.periodType === 'TRIAL';
  const state = best.lifetime ? 'lifetime'
    : best.billingIssue ? 'billing_issue'
      : !best.willRenew ? 'cancelled'
        : trial ? 'trial' : 'active';
  return {
    premium: true,
    state,
    plan: best.lifetime ? 'lifetime' : PRODUCTS[best.productId] || 'yearly',
    productId: best.productId,
    expiresAt: best.lifetime ? null : new Date(until(best)).toISOString(),
    willRenew: Boolean(best.willRenew),
    trial,
  };
}
