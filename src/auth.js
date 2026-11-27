// Checks the Firebase ID token the app sends. Only Google's public keys are
// needed, so there is no secret key file to look after.
import { createRemoteJWKSet, jwtVerify } from 'jose';

const GOOGLE_KEYS = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

export function firebaseVerifier(projectId, keys = createRemoteJWKSet(new URL(GOOGLE_KEYS))) {
  return async (token) => {
    const { payload } = await jwtVerify(token, keys, {
      algorithms: ['RS256'],
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
      requiredClaims: ['sub', 'exp', 'iat'],
    });
    if (!payload.sub) throw new Error('Token has no user');
    return { uid: payload.sub, provider: payload.firebase?.sign_in_provider };
  };
}

export function requireAccount(verify) {
  return async (req, res, next) => {
    const [type, token] = (req.get('authorization') || '').split(' ');
    if (type !== 'Bearer' || !token) return res.status(401).json({ error: 'Sign in required' });
    try {
      req.user = await verify(token);
    } catch (e) {
      return res.status(401).json({ error: 'Sign in again' });
    }
    // Guests keep their data on the phone only.
    if (req.user.provider === 'anonymous') return res.status(403).json({ error: 'Link an account to back up' });
    return next();
  };
}
