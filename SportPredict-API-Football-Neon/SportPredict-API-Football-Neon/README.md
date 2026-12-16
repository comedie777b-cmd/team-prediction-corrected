# SportPredict — Neon PostgreSQL + API-Football

## Render environment variables
- `DATABASE_URL`: Neon PostgreSQL connection string.
- `ADMIN_PASSWORD`: strong admin password.
- `API_FOOTBALL_KEY`: API key from https://dashboard.api-football.com/.
- `NODE_VERSION`: use 22 (or another supported Node.js LTS).

## Render commands
- Build: `npm install`
- Start: `npm start`

## API routes
- `GET /api/football/fixtures?date=YYYY-MM-DD` — fixtures for a date, Dakar timezone.
- `GET /api/football/live` — live fixtures.
- `GET /api/football/leagues?search=NAME` — current leagues or league search.
- `GET /api/football/standings?league=ID&season=YYYY` — league standings.

The API key is read only by the Node server and is never sent to the browser. Results are cached briefly to reduce API usage. Existing manual predictions, membership, payments, admin tools and PostgreSQL storage are retained.
