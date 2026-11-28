// Public tracking endpoints (app and website) and the private admin endpoints.
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { validateBatch, validateSurvey } from './spec.js';
import { isBot, validateBotHit, validateWebEvent } from './webSpec.js';
import { placeFrom, recorder } from './record.js';
import { buildSummary, recentUsers } from './summary.js';
import { toCsv, toReport } from './export.js';

const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

// Which websites may call these from a browser. Phones and servers send no origin.
function cors(allowed) {
  return (req, res, next) => {
    const origin = req.get('origin');
    if (origin) {
      if (!allowed.includes(origin) && !LOCAL.test(origin)) return res.status(403).json({ error: 'Origin not allowed' });
      res.set({
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Expose-Headers': 'X-Admin-Token',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin',
      });
    }
    return req.method === 'OPTIONS' ? res.status(204).end() : next();
  };
}

const limit = (max, minutes = 1) => rateLimit({ windowMs: minutes * 60_000, limit: max, standardHeaders: 'draft-7', legacyHeaders: false });

export function analyticsRoutes({ store, tools, auth, webOrigins, subscriberCounts }) {
  const router = express.Router();
  const record = recorder(store, tools);
  const body = express.json({ limit: '60kb' });

  router.use(['/v1', '/admin'], cors(webOrigins));

  router.post('/v1/events', limit(120), body, async (req, res) => {
    const v = validateBatch(req.body);
    if (!v.ok) return res.status(400).json({ error: v.error });
    const accepted = await record.app(v.batch, placeFrom(req));
    return res.status(202).json({ accepted });
  });

  router.post('/v1/survey', limit(20), body, async (req, res) => {
    const v = validateSurvey(req.body);
    if (!v.ok) return res.status(400).json({ error: v.error });
    await record.survey(v.survey, placeFrom(req));
    return res.status(202).json({ accepted: 1 });
  });

  router.post('/v1/web', limit(120), body, async (req, res) => {
    if (isBot(req.get('user-agent'))) return res.status(202).json({ accepted: 0 });
    const v = validateWebEvent(req.body);
    if (!v.ok) return res.status(400).json({ error: v.error });
    await record.web(v.event, placeFrom(req));
    return res.status(202).json({ accepted: 1 });
  });

  // The website's server reports crawlers (they do not run browser scripts).
  router.post('/v1/bot', limit(600), body, async (req, res) => {
    const v = validateBotHit(req.body);
    if (!v.ok) return res.status(400).json({ error: v.error });
    await record.bot(v.hit);
    return res.status(202).json({ accepted: 1 });
  });

  // Only failed attempts count, so signing in normally is never blocked.
  const loginLimit = rateLimit({ windowMs: 15 * 60_000, limit: 8, skipSuccessfulRequests: true, standardHeaders: 'draft-7', legacyHeaders: false });

  router.use('/admin', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  router.post('/admin/login', loginLimit, body, (req, res) => {
    if (auth.problem) return res.status(503).json({ error: auth.problem });
    if (!auth.check(req.body?.username, req.body?.password)) return res.status(401).json({ error: 'Wrong username or password' });
    return res.json({ token: auth.issue() });
  });

  const admin = [limit(120), (req, res, next) => {
    if (auth.problem) return res.status(503).json({ error: auth.problem });
    const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!auth.verify(token)) return res.status(401).json({ error: 'Please sign in again' });
    res.set('X-Admin-Token', auth.issue()); // a fresh token: the browser keeps it
    return next();
  }];
  const params = (req) => ({
    days: req.query.days,
    env: ['prod', 'dev', 'all'].includes(req.query.env) ? req.query.env : 'prod',
    limit: req.query.limit,
  });
  const summary = (req) => buildSummary({ store, tools, subscriberCounts }, params(req));

  router.get('/admin/summary', ...admin, async (req, res) => res.json(await summary(req)));
  router.get('/admin/users', ...admin, async (req, res) => res.json({ users: await recentUsers({ store }, params(req)) }));
  router.get('/admin/users/:id', ...admin, async (req, res) => {
    if (!/^[A-Za-z0-9-]{8,64}$/.test(req.params.id)) return res.status(400).json({ error: 'Invalid id' });
    return res.json({ events: await store.installEvents(req.params.id) });
  });
  router.get('/admin/export.csv', ...admin, async (req, res) => res.type('text/csv').send(toCsv(await summary(req))));
  router.get('/admin/report.txt', ...admin, async (req, res) => res.type('text/plain').send(toReport(await summary(req))));

  return { router, record };
}
