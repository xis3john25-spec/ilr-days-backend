// Admin dashboard login. The username and password come from the environment
// and are never stored in the code.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const MIN_LIVE_PASSWORD = 12;
// Every visit renews the sign-in, so it only ends after this long unused.
const SESSION_MS = 180 * 24 * 3600 * 1000;

function same(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

// `live` is the deployed server. A short test password such as "1" only ever
// works on your own computer; on the live server the dashboard stays off.
export function adminAuth({ username = '', password = '', secret = '', live = false } = {}) {
  const problem = !username || !password
    ? 'Set ADMIN_USERNAME and ADMIN_PASSWORD.'
    : live && password.length < MIN_LIVE_PASSWORD
      ? `ADMIN_PASSWORD must be at least ${MIN_LIVE_PASSWORD} characters on the live server.`
      : null;
  // Changing the password or the secret signs everyone out.
  const key = `${secret}\n${username}\n${password}`;
  const sign = (payload) => createHmac('sha256', key).update(payload).digest('base64url');

  const issue = (now = Date.now()) => {
    const payload = Buffer.from(JSON.stringify({ exp: now + SESSION_MS })).toString('base64url');
    return `${payload}.${sign(payload)}`;
  };

  const verify = (token, now = Date.now()) => {
    if (problem || typeof token !== 'string') return false;
    const [payload, signature] = token.split('.');
    if (!payload || !signature || !same(signature, sign(payload))) return false;
    try {
      return JSON.parse(Buffer.from(payload, 'base64url').toString()).exp > now;
    } catch {
      return false;
    }
  };

  return {
    problem,
    issue,
    verify,
    // Both are always compared, so timing does not reveal which one was wrong.
    check(u, p) {
      const userOk = same(u ?? '', username);
      const passOk = same(p ?? '', password);
      return !problem && userOk && passOk;
    },
  };
}
