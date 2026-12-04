// Entry point: runs locally with `npm start` and as a function on Vercel.
import 'dotenv/config';
import { createApp } from './src/app.js';
import { firebaseVerifier } from './src/auth.js';
import { connectMongo, mongoStore } from './src/store.js';
import { premiumService, revenueCatApi } from './src/premium/service.js';
import { mongoSubscribers } from './src/premium/store.js';
import { mongoAnalytics } from './src/analytics/store.js';
import { dayTools } from './src/analytics/days.js';
import { adminAuth } from './src/admin/auth.js';
import { mongoPreferences } from './src/preferences.js';

const {
  MONGODB_URI, PORT = 4000, FIREBASE_PROJECT_ID = 'ilr-days', SUPPORT_EMAIL, VERCEL,
  REVENUECAT_WEBHOOK_AUTH, REVENUECAT_SECRET_API_KEY,
  ADMIN_USERNAME, ADMIN_PASSWORD, ADMIN_SESSION_SECRET, ANALYTICS_TIMEZONE, WEB_ORIGINS, NODE_ENV,
} = process.env;

const subscribers = mongoSubscribers(MONGODB_URI);
const auth = adminAuth({
  username: ADMIN_USERNAME,
  password: ADMIN_PASSWORD,
  secret: ADMIN_SESSION_SECRET || REVENUECAT_WEBHOOK_AUTH || MONGODB_URI,
  live: Boolean(VERCEL) || NODE_ENV === 'production',
});

const app = createApp({
  store: mongoStore(MONGODB_URI),
  verify: firebaseVerifier(FIREBASE_PROJECT_ID),
  premium: premiumService(subscribers, revenueCatApi(REVENUECAT_SECRET_API_KEY)),
  preferences: mongoPreferences(MONGODB_URI),
  webhookAuth: REVENUECAT_WEBHOOK_AUTH,
  supportEmail: SUPPORT_EMAIL,
  trustProxy: Boolean(VERCEL),
  analytics: {
    store: mongoAnalytics(MONGODB_URI),
    tools: dayTools(ANALYTICS_TIMEZONE || undefined),
    auth,
    webOrigins: (WEB_ORIGINS || 'https://ilrdays.com,https://www.ilrdays.com,https://ilr-days.vercel.app').split(',').map((o) => o.trim()).filter(Boolean),
    subscriberCounts: subscribers.counts,
  },
});

export default app;

// Vercel calls the exported app itself; only listen on your own machine.
if (!VERCEL) {
  try {
    await connectMongo(MONGODB_URI);
  } catch (e) {
    console.error(`Could not connect to MongoDB: ${e.message}. Check MONGODB_URI in .env.`);
    process.exit(1);
  }
  app.listen(PORT, () => console.log(`ILR Days backend running on port ${PORT}`));
}
