// Applies RevenueCat updates to the database.
import { applyEvent, fromSubscriber, mergeProducts, statusOf } from './rules.js';

const isAnonymous = (id) => id.startsWith('$RCAnonymousID:');
const valid = (id) => typeof id === 'string' && id.length > 0 && id.length <= 200;

// Reads RevenueCat's current record. Needs a secret API key (optional).
export function revenueCatApi(secretKey) {
  if (!secretKey) return null;
  return async (appUserId) => {
    const res = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(appUserId)}`, {
      headers: { Authorization: `Bearer ${secretKey}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`RevenueCat answered ${res.status}`);
    return (await res.json()).subscriber;
  };
}

export function premiumService(subscribers, fetchSubscriber = null) {
  // Save under `id`, folding in records from any other IDs of the same customer.
  // Retries if another request saved the same record at the same moment.
  async function update(id, otherIds, change) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const docs = await subscribers.find([id, ...otherIds]);
      const own = docs.find((d) => d.id === id);
      const current = mergeProducts(...docs.map((d) => d.products));
      const products = change(current);
      const status = statusOf(products);
      if (await subscribers.save(id, { products, status }, own?.version || 0)) {
        const old = docs.filter((d) => d.id !== id).map((d) => d.id);
        if (old.length) await subscribers.remove(old);
        return status;
      }
    }
    throw new Error('Could not save the subscription, please retry');
  }

  // The truth from RevenueCat if we can reach it, otherwise null.
  async function latest(id) {
    if (!fetchSubscriber) return null;
    try {
      return fromSubscriber(await fetchSubscriber(id));
    } catch (e) {
      console.error('RevenueCat check failed:', e.message);
      return null;
    }
  }

  // A purchase moved from one customer to another (for example by Restore).
  async function transfer(from, to) {
    const target = to.find((id) => !isAnonymous(id)) || to[0];
    if (!target) return;
    const sources = from.filter((id) => !to.includes(id));
    const fresh = await latest(target);
    await update(target, sources, (current) => fresh || current);
    for (const id of to.filter((other) => other !== target)) await subscribers.remove([id]);
  }

  return {
    async handleEvent(event) {
      if (event.type === 'TRANSFER') {
        await transfer((event.transferred_from || []).filter(valid), (event.transferred_to || []).filter(valid));
        return;
      }
      const ids = [...new Set([event.app_user_id, event.original_app_user_id, ...(event.aliases || [])].filter(valid))];
      // Prefer the signed-in account ID over RevenueCat's anonymous one.
      const id = ids.find((x) => !isAnonymous(x)) || ids[0];
      if (!id || !applyEvent({}, event)) return; // test event or not about premium
      const fresh = await latest(id);
      await update(id, ids.filter((x) => x !== id), (current) => fresh || applyEvent(current, event) || current);
    },

    // Current status. Also creates a "not premium" record, so every account that
    // signs in is visible in the database.
    async status(uid) {
      const [doc] = await subscribers.find([uid]);
      if (doc) return statusOf(doc.products);
      await subscribers.save(uid, { products: {}, status: statusOf({}) }, 0);
      return statusOf({});
    },

    // Called by the app after buying, restoring or signing in.
    async refresh(uid) {
      const fresh = await latest(uid);
      if (!fresh) return this.status(uid);
      return update(uid, [], () => fresh);
    },

    remove: (uid) => subscribers.remove([uid]),
  };
}
