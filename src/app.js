import { timingSafeEqual } from 'node:crypto';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { requireAccount } from './auth.js';
import { cleanData, cleanLanguage, isInvalid } from './validate.js';
import { analyticsRoutes } from './analytics/routes.js';

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Compares secrets without leaking how much of them matched.
function sameSecret(given, expected) {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createApp({
  store, verify, premium, webhookAuth = '', supportEmail = '', limit = 120, trustProxy = false, analytics, preferences,
}) {
  const app = express();
  // Behind Vercel's proxy, this lets rate limiting see each visitor's address.
  if (trustProxy) app.set('trust proxy', 1);
  app.use(helmet());
  const tracking = analytics ? analyticsRoutes(analytics) : null;
  if (tracking) app.use(tracking.router);

  app.get('/', (req, res) => res.json({ ok: true, name: 'ILR Days backend' }));
  app.get('/health', (req, res) => res.json({ ok: true }));

  // Google Play asks for a web page explaining how to delete an account.
  app.get('/delete-account', (req, res) => {
    const contact = supportEmail
      ? `<p>If you can no longer open the app, email <b>${escapeHtml(supportEmail)}</b> from your account's email address and ask us to delete your ILR Days account.</p>`
      : '';
    res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Delete your ILR Days account</title><h1>Delete your ILR Days account</h1>
<ol><li>Open ILR Days and go to <b>More</b>.</li><li>Tap <b>Delete account</b>.</li><li>Sign in once more to confirm.</li></ol>
<p>This permanently removes your account and your cloud backup. Trips saved on your phone stay there until you reset or delete the app.</p>${contact}</html>`);
  });

  // Called by RevenueCat, not by the app, so it has its own secret header.
  // Anything other than 200 makes RevenueCat try again later.
  app.post('/api/webhooks/revenuecat', express.json({ limit: '200kb' }), async (req, res) => {
    if (!premium || !webhookAuth) return res.status(503).json({ error: 'Webhook is not set up' });
    const header = req.get('authorization') || '';
    const allowed = sameSecret(header, webhookAuth) || sameSecret(header, `Bearer ${webhookAuth}`);
    if (!allowed) return res.status(401).json({ error: 'Not allowed' });
    const event = req.body?.event;
    if (!event || typeof event.type !== 'string') return res.status(400).json({ error: 'Invalid event' });
    await premium.handleEvent(event);
    // Dashboard figures only: a failure here must not make RevenueCat retry.
    await tracking?.record.payment(event).catch((e) => console.error('Payment not recorded:', e.message));
    return res.json({ received: true });
  });

  const api = express.Router();
  api.use(rateLimit({ windowMs: 15 * 60 * 1000, limit, standardHeaders: 'draft-7', legacyHeaders: false }));
  api.use(requireAccount(verify));
  api.use(express.json({ limit: '1mb' }));
  api.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  api.get('/me/data', async (req, res) => {
    res.json(await store.get(req.user.uid));
  });

  api.put('/me/data', async (req, res) => {
    const base = req.body?.baseRevision;
    if (!Number.isInteger(base) || base < 0) return res.status(400).json({ error: 'Invalid revision' });
    const data = cleanData(req.body.data);
    const revision = await store.save(req.user.uid, data, base);
    if (revision === null) return res.status(409).json({ error: 'The backup changed. Sync again.' });
    return res.json({ revision });
  });

  // The language a signed-in user reads the app in.
  if (preferences) {
    api.put('/me/language', async (req, res) => {
      await preferences.setLanguage(req.user.uid, cleanLanguage(req.body?.language));
      res.status(204).end();
    });
  }

  if (premium) {
    api.get('/me/premium', async (req, res) => {
      res.json(await premium.status(req.user.uid));
    });
    api.post('/me/premium/refresh', async (req, res) => {
      res.json(await premium.refresh(req.user.uid));
    });
  }

  // Used by "Delete account": removes everything held about this user.
  api.delete('/me/data', async (req, res) => {
    await store.remove(req.user.uid);
    if (preferences) await preferences.remove(req.user.uid);
    if (premium) await premium.remove(req.user.uid);
    res.status(204).end();
  });

  app.use('/api', api);

  // Never log request bodies: they contain travel history.
  app.use((err, req, res, next) => {
    if (isInvalid(err)) return res.status(400).json({ error: err.message });
    if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: 'Bad request' });
    console.error(err.name, err.message);
    return res.status(500).json({ error: 'Server error' });
  });

  return app;
}
