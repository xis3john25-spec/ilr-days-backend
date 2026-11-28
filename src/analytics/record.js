// Turns incoming reports into database writes. Works with any analytics store.

// MongoDB field names cannot contain "." (website addresses do).
export const encodeKey = (s) => String(s).replace(/\./g, '%2E');
export const decodeKey = (s) => String(s).replace(/%2E/g, '.');

function counter() {
  const inc = {};
  const add = (key) => { inc[key] = (inc[key] || 0) + 1; };
  const count = (name, dims = {}) => {
    add(`counts.${name}`);
    for (const [dim, value] of Object.entries(dims)) {
      if (value) add(`dims.${name}.${dim}.${encodeKey(value)}`);
    }
  };
  return { inc, count };
}

// "Where the user is": Vercel adds these headers. The IP address is never kept.
export function placeFrom(req) {
  const country = String(req.get('x-vercel-ip-country') || '').slice(0, 2).toUpperCase();
  let city = String(req.get('x-vercel-ip-city') || '');
  try {
    city = decodeURIComponent(city);
  } catch {
    city = '';
  }
  return { country: /^[A-Z]{2}$/.test(country) ? country : undefined, city: city.slice(0, 60) || undefined };
}

export function recorder(store, { dayKey }) {
  return {
    async app(batch, place, now = Date.now()) {
      const { events, traits, installId, ...device } = batch;
      const dated = events.map((e) => ({ ...e, installId, day: dayKey(e.ts), env: batch.env }));
      const first = Math.min(...events.map((e) => e.ts));
      const isNew = await store.upsertInstall(installId, {
        onCreate: { firstSeen: first, firstDay: dayKey(first) },
        always: { ...device, ...place, traits, lastSeen: now, lastDay: dayKey(now) },
      });

      const days = new Map();
      for (const e of dated) {
        if (!days.has(e.day)) days.set(e.day, counter());
        days.get(e.day).count(e.name, e.props);
      }
      if (isNew) {
        const day = dayKey(first);
        if (!days.has(day)) days.set(day, counter());
        days.get(day).count('new_install', { country: place.country });
      }

      await store.addEvents(dated);
      for (const [day, c] of days) {
        await store.addActive(day, installId, batch.env);
        await store.increment('app', day, batch.env, c.inc);
      }
      return events.length;
    },

    async survey(survey, place, now = Date.now()) {
      await store.addSurvey({ ...survey, country: place.country, day: dayKey(now), at: now });
    },

    async web(event, place, now = Date.now()) {
      const day = dayKey(now);
      const c = counter();
      const { channel, source, page, landing } = event;
      if (event.name === 'web_visit') c.count('web_visit', { channel, source, landing, country: place.country, ai_landing: isAi(channel) ? `${channel}~${landing}` : null });
      else if (event.name === 'page_view') c.count('page_view', { page });
      else c.count(event.name, { channel, page });

      // Unique people per day, and which of them clicked or used the calculator.
      const isNew = await store.addVisitor({ day, env: event.env, visitorId: event.visitorId, action: event.name });
      if (isNew) c.count(`unique_${event.name}`, { channel });
      await store.increment('web', day, event.env, c.inc);
    },

    async bot(hit, now = Date.now()) {
      const day = dayKey(now);
      const c = counter();
      c.count('bot_hit', { bot: hit.bot, kind: hit.kind, page: `${hit.kind}~${hit.page}` });
      await store.increment('web', day, hit.env, c.inc);
    },

    // From a RevenueCat webhook. Repeats are ignored by the store.
    async payment(event, now = Date.now()) {
      if (!event?.id || !event.type || event.type === 'TEST') return;
      const at = Number(event.event_timestamp_ms) || now;
      await store.addPayment({
        eventId: String(event.id).slice(0, 120),
        type: String(event.type).slice(0, 60),
        env: event.environment === 'PRODUCTION' ? 'prod' : 'dev',
        productId: String(event.product_id || '').slice(0, 80),
        periodType: String(event.period_type || '').slice(0, 20),
        priceUsd: Number.isFinite(event.price) ? event.price : 0,
        price: Number.isFinite(event.price_in_purchased_currency) ? event.price_in_purchased_currency : 0,
        currency: String(event.currency || '').slice(0, 3),
        country: String(event.country_code || '').slice(0, 2).toUpperCase() || undefined,
        cancelReason: String(event.cancel_reason || event.expiration_reason || '').slice(0, 40) || undefined,
        trialConversion: event.is_trial_conversion === true,
        day: dayKey(at),
        at,
      });
    },
  };
}

const isAi = (channel) => ['chatgpt', 'perplexity', 'gemini', 'claude', 'copilot', 'other_ai'].includes(channel);
