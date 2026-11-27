// Entry point: runs locally with `npm start` and as a function on Vercel.
import 'dotenv/config';
import { createApp } from './src/app.js';
import { firebaseVerifier } from './src/auth.js';
import { connectMongo, mongoStore } from './src/store.js';
import { premiumService, revenueCatApi } from './src/premium/service.js';
import { mongoSubscribers } from './src/premium/store.js';

const {
  MONGODB_URI, PORT = 4000, FIREBASE_PROJECT_ID = 'ilr-days', SUPPORT_EMAIL, VERCEL,
  REVENUECAT_WEBHOOK_AUTH, REVENUECAT_SECRET_API_KEY,
} = process.env;

const app = createApp({
  store: mongoStore(MONGODB_URI),
  verify: firebaseVerifier(FIREBASE_PROJECT_ID),
  premium: premiumService(mongoSubscribers(MONGODB_URI), revenueCatApi(REVENUECAT_SECRET_API_KEY)),
  webhookAuth: REVENUECAT_WEBHOOK_AUTH,
  supportEmail: SUPPORT_EMAIL,
  trustProxy: Boolean(VERCEL),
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
