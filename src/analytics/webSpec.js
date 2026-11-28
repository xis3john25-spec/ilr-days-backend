// Website tracking: visits, page views, calculator use, App Store clicks, and
// AI crawlers reading the site. The traffic channel is always worked out here,
// never trusted from the browser.

export const WEB_EVENTS = new Set(['web_visit', 'page_view', 'calculator_used', 'store_click']);

export const AI_CHANNELS = ['chatgpt', 'perplexity', 'gemini', 'claude', 'copilot', 'other_ai'];

// Source (utm_source or referrer host) to channel. First match wins.
const CHANNEL_RULES = [
  [/chatgpt|openai/, 'chatgpt'],
  [/perplexity/, 'perplexity'],
  [/gemini|bard\.google|aistudio/, 'gemini'],
  [/claude|anthropic/, 'claude'],
  [/copilot|bing\.com\/chat/, 'copilot'],
  [/deepseek|you\.com|phind|kagi|grok|x\.ai|meta\.ai|mistral|poe\.com/, 'other_ai'],
  [/google\./, 'google'],
  [/bing\./, 'bing'],
  [/duckduckgo|yahoo\.|ecosia|brave\.com|yandex|baidu|startpage|qwant/, 'other_search'],
  [/reddit|redd\.it/, 'reddit'],
  [/instagram|(^|\.)ig\.me/, 'instagram'],
  [/facebook|twitter|(^|\.)x\.com|(^|\.)t\.co$|linkedin|youtube|tiktok|pinterest|whatsapp|telegram|quora|threads\.net/, 'social'],
];

export function classifyChannel(source) {
  const s = String(source || '').toLowerCase();
  if (!s || s === 'direct') return 'direct';
  return CHANNEL_RULES.find(([pattern]) => pattern.test(s))?.[1] || 'other';
}

// AI crawlers, recognised by their user agent. `kind` says why they came:
//   answer  fetched a page while answering someone's question
//   search  indexing for an AI search product
//   train   collecting pages for model training
const BOTS = [
  [/chatgpt-user/i, 'chatgpt-user', 'answer'],
  [/oai-searchbot/i, 'oai-searchbot', 'search'],
  [/gptbot/i, 'gptbot', 'train'],
  [/perplexity-user/i, 'perplexity-user', 'answer'],
  [/perplexitybot/i, 'perplexitybot', 'search'],
  [/claude-user/i, 'claude-user', 'answer'],
  [/claude-searchbot/i, 'claude-searchbot', 'search'],
  [/claudebot|anthropic-ai/i, 'claudebot', 'train'],
  [/meta-externalagent/i, 'meta-externalagent', 'train'],
  [/ccbot/i, 'ccbot', 'train'],
  [/google-extended/i, 'google-extended', 'train'],
  [/bingbot/i, 'bingbot', 'search'],
  [/googlebot/i, 'googlebot', 'search'],
  [/applebot/i, 'applebot', 'search'],
];

export function classifyBot(userAgent) {
  const hit = BOTS.find(([pattern]) => pattern.test(String(userAgent || '')));
  return hit ? { bot: hit[1], kind: hit[2] } : null;
}

// People only: crawlers and link previews are not visitors.
export const isBot = (userAgent) => /bot|crawl|spider|headless|lighthouse|preview|slurp|facebookexternalhit|embedly|pingdom|uptime|monitor|chatgpt-user|perplexity-user|claude-user/i.test(userAgent || '');

export function sanitizeSource(v) {
  return String(v ?? '').toLowerCase().trim()
    .replace(/^https?:\/\//, '').replace(/^www\./, '')
    .replace(/[^a-z0-9._-]/g, '_')
    .slice(0, 60) || 'direct';
}

// Pathname only: no query or hash, at most 3 short segments.
export function sanitizePath(v) {
  if (typeof v !== 'string') return null;
  const p = v.split('?')[0].split('#')[0].toLowerCase().replace(/\/+$/, '') || '/';
  if (p === '/') return '/';
  if (!p.startsWith('/')) return null;
  const parts = p.slice(1).split('/');
  if (parts.length > 3 || !parts.every((s) => /^[a-z0-9._-]{1,70}$/.test(s)) || parts[0] === 'admin') return null;
  return p;
}

export function validateWebEvent(body) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid body' };
  if (!WEB_EVENTS.has(body.name)) return { ok: false, error: 'Unknown event' };
  if (typeof body.visitorId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(body.visitorId)) return { ok: false, error: 'Invalid visitorId' };
  const page = sanitizePath(body.page);
  if (!page) return { ok: false, error: 'Invalid page' };
  const source = sanitizeSource(body.source);
  return {
    ok: true,
    event: {
      name: body.name,
      visitorId: body.visitorId,
      env: body.env === 'dev' ? 'dev' : 'prod',
      source,
      channel: classifyChannel(source),
      page,
      landing: sanitizePath(body.landing) || page,
    },
  };
}

export function validateBotHit(body) {
  const found = classifyBot(body?.userAgent);
  const page = sanitizePath(body?.page);
  if (!found || !page) return { ok: false, error: 'Not an AI or search crawler' };
  return { ok: true, hit: { ...found, page, env: body.env === 'dev' ? 'dev' : 'prod' } };
}
