# Team Prediction

Black, responsive interface for the existing SportPredict app. The existing Node API, member accounts, 3-day trial, premium plans, Wave/Orange Money request workflow, admin approvals, prediction publishing and result tracking are retained.

## Run locally
- Node.js 18 or newer.
- Set a strong admin password, then run:
  - Windows PowerShell: `$env:ADMIN_PASSWORD="use-a-long-unique-password"; npm start`
  - macOS/Linux: `ADMIN_PASSWORD="use-a-long-unique-password" npm start`
- Open http://localhost:3000
- Admin: http://localhost:3000/#admin

No npm packages are required.

## Before publishing
1. Open `server.js` and replace the Wave and Orange Money numbers with the real receiving numbers you control. The supplied project currently has the same placeholder number in both fields.
2. Set `ADMIN_PASSWORD` in your hosting provider's environment variables. Never publish with the default `change-me-now`.
3. Deploy to a Node.js host such as Render, Railway, or a VPS. This is a Node server and is not a static-only Netlify site.
4. Use HTTPS and a persistent disk/volume for `data.json`; otherwise member and prediction data can be lost on redeploy/restart.
5. Test signup, login, premium payment request, admin approval, publishing a pick and settling a result.

## Important
Predictions are not guarantees. Payment verification remains manual: the member submits a transaction reference, the admin checks the payment in Wave/Orange Money, then approves it in the admin panel.
