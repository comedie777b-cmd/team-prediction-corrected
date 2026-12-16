# Team Prediction / SportPredict — Neon PostgreSQL

This version keeps the existing interface and API while storing accounts, sessions, admin sessions, predictions and payment requests in PostgreSQL (Neon). Database tables are created automatically at first startup.

## Requirements
- Node.js 18 or newer
- A Neon PostgreSQL database

## Configure Neon
1. Create a project/database in Neon.
2. In the Neon dashboard, open **Connect** and copy the connection string (use the pooled connection string if your host recommends it).
3. Set `DATABASE_URL` in your hosting provider's environment variables. Keep the full password private; never commit it to Git or share it in chat.
4. Set `ADMIN_PASSWORD` to a strong, unique password. Do not use the built-in fallback in production.

## Run locally (Windows PowerShell)
```powershell
npm install
$env:DATABASE_URL="postgresql://USER:PASSWORD@HOST/DBNAME?sslmode=require"
$env:ADMIN_PASSWORD="your-long-unique-password"
npm start
```
Then open http://localhost:3000 and the admin page at http://localhost:3000/#admin.

## Deploy
Deploy as a Node.js web service on Render, Railway, or another Node-capable host (not a static-only hosting target). Add `DATABASE_URL` and `ADMIN_PASSWORD` as environment variables. The server creates its tables automatically on startup.

## Data and migration notes
- New signups, sessions, predictions and payment requests are saved in Neon PostgreSQL.
- Existing JSON data is not imported automatically. The ZIP supplied for this update did not include `data.json`, so no historical accounts or records could be migrated.
- The current app's API and front-end routes are retained.
- This implementation serializes writes and persists the existing in-memory data model in PostgreSQL. For a small/medium deployment it minimizes changes to existing behavior; for high concurrent traffic, a later step should replace whole-state persistence with per-record SQL operations.
- Payment verification remains manual: the member submits a transaction reference, the admin checks the payment in Wave/Orange Money, then approves it in the admin panel.

## Before going live
1. Confirm the Wave and Orange Money receiving numbers in `server.js` are yours and correct.
2. Set a strong `ADMIN_PASSWORD` and keep `DATABASE_URL` secret.
3. Test signup, login, logout, trial expiry, premium request, admin approval/rejection, manual premium grant, prediction publishing, result settlement and deletion.
4. Use HTTPS on the deployed service.

Predictions are not guarantees.
