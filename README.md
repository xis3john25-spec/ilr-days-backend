# ILR Days - Backend

Node.js + Express + MongoDB. Backs up trips for users signed in with Apple or Google.
Guests are never uploaded.

## Run

1. Put your MongoDB connection string in `.env` (`MONGODB_URI=`). See `.env.example`.
2. `npm install`
3. `npm start`
4. In the app's `.env`, set `EXPO_PUBLIC_API_URL=http://YOUR-PC-IP:PORT`, then `npx expo start -c`.

`npm test` runs the API tests. They do not need a database.

## API

All `/api` routes need `Authorization: Bearer <Firebase ID token>`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/me/data` | Read the backup: `{ revision, data }` |
| PUT | `/api/me/data` | Save `{ baseRevision, data }`; `409` if out of date |
| DELETE | `/api/me/data` | Delete the backup |
| GET | `/delete-account` | Public page for the Google Play data safety form |
| GET | `/health` | Health check |

## Premium (RevenueCat)

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/webhooks/revenuecat` | RevenueCat tells us about purchases, renewals, cancellations, refunds |
| GET | `/api/me/premium` | The signed-in user's status |
| POST | `/api/me/premium/refresh` | Re-check with RevenueCat (called by the app) |

Records are in the `subscribers` collection: `premium`, `state`, `plan`, `expiresAt`, `willRenew`.
The stored fields change when an event arrives; the API always re-checks the dates.

Set up:
1. Make a long random secret: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
2. In Vercel add it as `REVENUECAT_WEBHOOK_AUTH`. Optionally add `REVENUECAT_SECRET_API_KEY`
   (RevenueCat > API keys > New secret API key, version V1). Redeploy.
3. In RevenueCat > ILR Days > Integrations > Webhooks add
   `https://ilr-days-backend.vercel.app/api/webhooks/revenuecat`, set the Authorization header
   to the same secret, include sandbox and production events, then send a test event.

Without the secret API key, a guest's purchase appears under their account only at
the next RevenueCat event (for example a renewal).

## Deploy on Vercel

1. In this folder run `npx vercel@latest` and follow the questions, or import the project at vercel.com.
2. In Vercel > Project > Settings > Environment Variables add `MONGODB_URI`,
   `FIREBASE_PROJECT_ID` and `SUPPORT_EMAIL`. `.env` is not uploaded, and `PORT` is not needed.
3. In MongoDB Atlas > Network Access, allow connections from Vercel
   (Vercel addresses change, so this usually means `0.0.0.0/0`; use a strong database password).
4. Run `npx vercel@latest --prod`, then open `https://YOUR-APP.vercel.app/health`.
5. Put that address in the app's `.env` as `EXPO_PUBLIC_API_URL`.

## Analytics and admin dashboard

| Endpoint | Who calls it |
|---|---|
| `POST /v1/events` | The app: anonymous usage events |
| `POST /v1/survey` | The app: why a payment was cancelled |
| `POST /v1/web` | The website: visits, calculator use, App Store taps |
| `POST /v1/bot` | The website's server: AI and search crawlers |
| `POST /admin/login`, `GET /admin/summary`, `/admin/users`, `/admin/export.csv`, `/admin/report.txt` | The dashboard at `https://ilr-days.vercel.app/admin/analytics` |

Settings (see `.env.example`). On Vercel add:

- `ADMIN_USERNAME`
- `ADMIN_PASSWORD`: at least 12 characters, or the dashboard stays off
- `ADMIN_SESSION_SECRET` (optional): any long random text
- `ANALYTICS_TIMEZONE` (optional, default `Asia/Kolkata`)
- `WEB_ORIGINS` (optional): only needed if the website gets a new address

The dashboard stays signed in until it goes unused for 180 days, you sign out,
or the password changes. Detailed events are deleted after 180 days. Country and city come from
Vercel's headers, so they show as unknown on your own computer. Money figures
come from the RevenueCat webhook.

`npm run demo` runs the dashboard endpoints with made-up data and no database.

## Before release

- Use the **HTTPS** Vercel address in the app.
- Set `SUPPORT_EMAIL`.
- Apple token revocation: in Firebase > Authentication > Apple > OAuth code flow
  configuration, add your Apple Team ID, Key ID and private key.
