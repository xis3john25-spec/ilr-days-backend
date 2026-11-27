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

## Deploy on Vercel

1. In this folder run `npx vercel@latest` and follow the questions, or import the project at vercel.com.
2. In Vercel > Project > Settings > Environment Variables add `MONGODB_URI`,
   `FIREBASE_PROJECT_ID` and `SUPPORT_EMAIL`. `.env` is not uploaded, and `PORT` is not needed.
3. In MongoDB Atlas > Network Access, allow connections from Vercel
   (Vercel addresses change, so this usually means `0.0.0.0/0`; use a strong database password).
4. Run `npx vercel@latest --prod`, then open `https://YOUR-APP.vercel.app/health`.
5. Put that address in the app's `.env` as `EXPO_PUBLIC_API_URL`.

## Before release

- Use the **HTTPS** Vercel address in the app.
- Set `SUPPORT_EMAIL`.
- Apple token revocation: in Firebase > Authentication > Apple > OAuth code flow
  configuration, add your Apple Team ID, Key ID and private key.
