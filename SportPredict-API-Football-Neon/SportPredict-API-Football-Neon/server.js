// SportPredict server: no dependencies, Node 18+. Run: ADMIN_PASSWORD=yourpassword node server.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const crypto = require('crypto');

// ---------- CONFIG (edit here) ----------
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'change-me-now';
const WHATSAPP = '221707589447'; // +221 70 758 94 47
const WHATSAPP_DISPLAY = '+221 70 758 94 47';
const TRIAL_DAYS = 3;
const PLANS = {
  monthly:   { label: 'Premium 1 month',  price: 5000,  days: 30 },
  quarterly: { label: 'Premium 3 months', price: 12000, days: 90 },
  yearly:    { label: 'Premium 12 months', price: 40000, days: 365 },
};
const PAY_NUMBERS = { // Wave and Orange Money receiving number
  wave: '+221 77 037 08 27',
  orange: '+221 77 037 08 27',
};
const CURRENCY = 'FCFA';
const API_FOOTBALL_KEY = process.env.API_FOOTBALL_KEY || '';
const API_FOOTBALL_BASE = 'https://v3.football.api-sports.io';
const footballCache = new Map();
const FOOTBALL_CACHE_TTL = 30 * 1000;

async function footballApi(endpoint, params = {}, ttl = FOOTBALL_CACHE_TTL) {
  if (!API_FOOTBALL_KEY) {
    const err = new Error('API_FOOTBALL_KEY is not configured on Render.');
    err.statusCode = 503;
    throw err;
  }
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && String(value).trim() !== '') query.set(key, String(value));
  }
  const queryString = query.toString();
  const url = `${API_FOOTBALL_BASE}/${endpoint}${queryString ? `?${queryString}` : ''}`;
  const cacheKey = url;
  const cached = footballCache.get(cacheKey);
  if (cached && Date.now() - cached.at < ttl) return cached.data;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { 'x-apisports-key': API_FOOTBALL_KEY },
      signal: controller.signal,
    });
    const data = await response.json();
    const hasApiErrors = data.errors && (Array.isArray(data.errors) ? data.errors.length > 0 : Object.keys(data.errors).length > 0);
    if (!response.ok || hasApiErrors) {
      const detail = hasApiErrors ? (Array.isArray(data.errors) ? data.errors.join('; ') : JSON.stringify(data.errors)) : (data.message || `HTTP ${response.status}`);
      const err = new Error(`API-Football: ${detail}`);
      err.statusCode = response.status === 429 ? 429 : 502;
      throw err;
    }
    footballCache.set(cacheKey, { at: Date.now(), data });
    return data;
  } finally {
    clearTimeout(timeout);
  }
}
// ----------------------------------------

// PostgreSQL is the source of truth. The in-memory object preserves the existing API logic.
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required. Add your Neon PostgreSQL connection string.');
  process.exit(1);
}
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === 'disable' ? false : { rejectUnauthorized: false },
  max: Number(process.env.PGPOOL_MAX || 10),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});
let db = { users: {}, sessions: {}, adminSessions: {}, predictions: [], requests: [] };
let saveQueue = Promise.resolve();

async function initDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS sp_users (
      id TEXT PRIMARY KEY, phone TEXT NOT NULL UNIQUE, data JSONB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sp_sessions (
      token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES sp_users(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS sp_admin_sessions (
      token TEXT PRIMARY KEY, data JSONB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sp_predictions (
      id TEXT PRIMARY KEY, kickoff BIGINT NOT NULL, data JSONB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sp_payment_requests (
      id TEXT PRIMARY KEY, tx_ref TEXT NOT NULL, status TEXT NOT NULL, created BIGINT NOT NULL, data JSONB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sp_predictions_kickoff_idx ON sp_predictions(kickoff DESC);
    CREATE INDEX IF NOT EXISTS sp_requests_created_idx ON sp_payment_requests(created DESC);
    CREATE INDEX IF NOT EXISTS sp_requests_tx_ref_idx ON sp_payment_requests(LOWER(tx_ref));
  `);
  const [users, sessions, admins, predictions, requests] = await Promise.all([
    pool.query('SELECT data FROM sp_users'),
    pool.query('SELECT token, user_id FROM sp_sessions'),
    pool.query('SELECT token, data FROM sp_admin_sessions'),
    pool.query('SELECT data FROM sp_predictions ORDER BY kickoff DESC'),
    pool.query('SELECT data FROM sp_payment_requests ORDER BY created DESC'),
  ]);
  db.users = Object.fromEntries(users.rows.map(r => [r.data.id, r.data]));
  db.sessions = Object.fromEntries(sessions.rows.map(r => [r.token, { userId: r.user_id }]));
  db.adminSessions = Object.fromEntries(admins.rows.map(r => [r.token, r.data]));
  db.predictions = predictions.rows.map(r => r.data);
  db.requests = requests.rows.map(r => r.data);
}

// Keep the current application's data model while committing every change to PostgreSQL.
// A serialized transaction prevents overlapping saves from replacing one another mid-write.
function save() {
  saveQueue = saveQueue.catch(() => {}).then(async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM sp_sessions');
      await client.query('DELETE FROM sp_admin_sessions');
      await client.query('DELETE FROM sp_predictions');
      await client.query('DELETE FROM sp_payment_requests');
      await client.query('DELETE FROM sp_users');
      for (const u of Object.values(db.users)) {
        await client.query('INSERT INTO sp_users(id, phone, data) VALUES($1,$2,$3::jsonb)', [u.id, u.phone, JSON.stringify(u)]);
      }
      for (const [t, v] of Object.entries(db.sessions)) {
        if (db.users[v.userId]) await client.query('INSERT INTO sp_sessions(token,user_id) VALUES($1,$2)', [t, v.userId]);
      }
      for (const [t, v] of Object.entries(db.adminSessions)) {
        await client.query('INSERT INTO sp_admin_sessions(token,data) VALUES($1,$2::jsonb)', [t, JSON.stringify(v)]);
      }
      for (const p of db.predictions) {
        await client.query('INSERT INTO sp_predictions(id,kickoff,data) VALUES($1,$2,$3::jsonb)', [p.id, p.kickoff || 0, JSON.stringify(p)]);
      }
      for (const q of db.requests) {
        await client.query('INSERT INTO sp_payment_requests(id,tx_ref,status,created,data) VALUES($1,$2,$3,$4,$5::jsonb)', [q.id, q.txRef, q.status, q.created || 0, JSON.stringify(q)]);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  });
  return saveQueue;
}
const now = () => Date.now();
const DAY = 86400000;
const id = () => crypto.randomBytes(8).toString('hex');
const token = () => crypto.randomBytes(24).toString('hex');

function hash(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
}
function verify(pw, stored) {
  const [salt, h] = stored.split(':');
  const a = Buffer.from(hash(pw, salt).split(':')[1], 'hex');
  return crypto.timingSafeEqual(a, Buffer.from(h, 'hex'));
}
const normPhone = (p) => String(p || '').replace(/[^\d+]/g, '');

// simple rate limit for login-like routes
const hits = {};
function limited(ip, key, max = 10, windowMs = 600000) {
  const k = ip + key, t = now();
  hits[k] = (hits[k] || []).filter((x) => t - x < windowMs);
  if (hits[k].length >= max) return true;
  hits[k].push(t);
  return false;
}

function userStatus(u) {
  const t = now();
  if (u.premiumUntil && u.premiumUntil > t) return 'premium';
  if (u.trialEnds > t) return 'trial';
  return 'expired';
}
const publicUser = (u) => ({
  id: u.id, name: u.name, phone: u.phone, status: userStatus(u),
  trialEnds: u.trialEnds, premiumUntil: u.premiumUntil || null,
});

function stats() {
  const settled = db.predictions.filter((p) => p.result === 'win' || p.result === 'loss');
  const wins = settled.filter((p) => p.result === 'win').length;
  const voids = db.predictions.filter((p) => p.result === 'void').length;
  return {
    total: db.predictions.length, settled: settled.length, wins,
    losses: settled.length - wins, voids,
    rate: settled.length ? Math.round((wins / settled.length) * 1000) / 10 : null,
  };
}

function cookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|; )' + name + '=([^;]+)'));
  return m ? m[1] : null;
}
function userFrom(req) {
  const s = db.sessions[cookie(req, 'sp')];
  return s ? db.users[s.userId] : null;
}
const isAdmin = (req) => !!db.adminSessions[cookie(req, 'spa')];

function send(res, code, obj, headers = {}) {
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json' }, headers));
  res.end(JSON.stringify(obj));
}
function body(req) {
  return new Promise((resolve, reject) => {
    let d = '';
    req.on('data', (c) => { d += c; if (d.length > 1e5) { req.destroy(); reject(); } });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch { resolve({}); } });
  });
}
const setCookie = (name, val, maxAgeSec) =>
  `${name}=${val}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}`;

function visiblePredictions(user) {
  const st = user ? userStatus(user) : 'none';
  const canSeePremium = st === 'premium' || st === 'trial';
  return db.predictions
    .slice().sort((a, b) => b.kickoff - a.kickoff)
    .map((p) => {
      const locked = p.tier === 'premium' && !canSeePremium;
      const base = { id: p.id, sport: p.sport, league: p.league, match: p.match, kickoff: p.kickoff, tier: p.tier, result: p.result || 'pending', locked };
      if (locked && p.result === 'pending') return base; // hide the pick until it is settled
      return Object.assign(base, { pick: p.pick, odds: p.odds, confidence: p.confidence, note: p.note });
    });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const ip = req.socket.remoteAddress;
  try {
    if (url.pathname.startsWith('/api/')) {
      const r = url.pathname.slice(5);
      const b = req.method === 'POST' ? await body(req) : {};
      const user = userFrom(req);

      if (r === 'config' && req.method === 'GET')
        return send(res, 200, { plans: PLANS, payNumbers: PAY_NUMBERS, whatsapp: WHATSAPP, whatsappDisplay: WHATSAPP_DISPLAY, trialDays: TRIAL_DAYS, currency: CURRENCY });

      // ---------- API-FOOTBALL (read-only public data; key stays on the server) ----------
      if (r.startsWith('football/')) {
        try {
          if (r === 'football/fixtures' && req.method === 'GET') {
            const date = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return send(res, 400, { error: 'Date must use YYYY-MM-DD.' });
            const data = await footballApi('fixtures', { date, timezone: 'Africa/Dakar' }, 60 * 1000);
            return send(res, 200, data);
          }
          if (r === 'football/live' && req.method === 'GET') {
            const data = await footballApi('fixtures', { live: 'all', timezone: 'Africa/Dakar' }, 20 * 1000);
            return send(res, 200, data);
          }
          if (r === 'football/leagues' && req.method === 'GET') {
            const search = String(url.searchParams.get('search') || '').slice(0, 60);
            const data = await footballApi('leagues', search ? { search } : { current: 'true' }, 6 * 60 * 60 * 1000);
            return send(res, 200, data);
          }
          if (r === 'football/standings' && req.method === 'GET') {
            const league = url.searchParams.get('league');
            const season = url.searchParams.get('season');
            if (!/^\d+$/.test(league || '') || !/^\d{4}$/.test(season || '')) return send(res, 400, { error: 'A numeric league ID and four-digit season are required.' });
            const data = await footballApi('standings', { league, season }, 60 * 60 * 1000);
            return send(res, 200, data);
          }
          return send(res, 404, { error: 'Football endpoint not found.' });
        } catch (err) {
          console.error('API-Football request failed:', err.message);
          return send(res, err.statusCode || 502, { error: err.message || 'Football data is temporarily unavailable.' });
        }
      }

      if (r === 'stats') return send(res, 200, stats());

      if (r === 'signup' && req.method === 'POST') {
        if (limited(ip, 'signup', 8)) return send(res, 429, { error: 'Too many attempts. Try later.' });
        const name = String(b.name || '').trim().slice(0, 60), phone = normPhone(b.phone), pw = String(b.password || '');
        if (!name || phone.length < 8 || pw.length < 6) return send(res, 400, { error: 'Name, valid phone and a password of 6+ characters are required.' });
        if (Object.values(db.users).some((u) => u.phone === phone)) return send(res, 409, { error: 'This phone number already has an account.' });
        const u = { id: id(), name, phone, pass: hash(pw), created: now(), trialEnds: now() + TRIAL_DAYS * DAY, premiumUntil: 0 };
        db.users[u.id] = u;
        const t = token(); db.sessions[t] = { userId: u.id };
        await save();
        return send(res, 200, { user: publicUser(u) }, { 'Set-Cookie': setCookie('sp', t, 30 * 86400) });
      }

      if (r === 'login' && req.method === 'POST') {
        if (limited(ip, 'login', 10)) return send(res, 429, { error: 'Too many attempts. Try later.' });
        const u = Object.values(db.users).find((x) => x.phone === normPhone(b.phone));
        if (!u || !verify(String(b.password || ''), u.pass)) return send(res, 401, { error: 'Wrong phone or password.' });
        const t = token(); db.sessions[t] = { userId: u.id }; await save();
        return send(res, 200, { user: publicUser(u) }, { 'Set-Cookie': setCookie('sp', t, 30 * 86400) });
      }

      if (r === 'logout') {
        delete db.sessions[cookie(req, 'sp')]; await save();
        return send(res, 200, { ok: true }, { 'Set-Cookie': setCookie('sp', '', 0) });
      }

      if (r === 'me') return send(res, 200, { user: user ? publicUser(user) : null, admin: isAdmin(req) });

      if (r === 'predictions') return send(res, 200, { predictions: visiblePredictions(user) });

      if (r === 'my-requests') {
        if (!user) return send(res, 401, { error: 'Sign in first.' });
        return send(res, 200, { requests: db.requests.filter((x) => x.userId === user.id).sort((a, b) => b.created - a.created) });
      }

      if (r === 'upgrade' && req.method === 'POST') {
        if (!user) return send(res, 401, { error: 'Sign in first.' });
        if (limited(ip, 'upgrade', 10)) return send(res, 429, { error: 'Too many requests.' });
        const plan = PLANS[b.plan];
        const method = ['wave', 'orange'].includes(b.method) ? b.method : null;
        const txRef = String(b.txRef || '').trim().slice(0, 40);
        if (!plan || !method || txRef.length < 4) return send(res, 400, { error: 'Choose a plan, a method and enter the transaction ID from your payment SMS.' });
        if (db.requests.some((x) => x.txRef.toLowerCase() === txRef.toLowerCase() && x.status !== 'rejected'))
          return send(res, 409, { error: 'This transaction ID was already submitted.' });
        const reqRow = { id: id(), userId: user.id, name: user.name, phone: user.phone, plan: b.plan, amount: plan.price, method, txRef, payerPhone: normPhone(b.payerPhone), status: 'pending', created: now() };
        db.requests.push(reqRow); await save();
        return send(res, 200, { request: reqRow });
      }

      // ---------- ADMIN ----------
      if (r === 'admin/login' && req.method === 'POST') {
        if (limited(ip, 'admin', 6)) return send(res, 429, { error: 'Too many attempts. Try later.' });
        const a = Buffer.from(String(b.password || '')), c = Buffer.from(ADMIN_PASSWORD);
        if (a.length !== c.length || !crypto.timingSafeEqual(a, c)) return send(res, 401, { error: 'Wrong admin password.' });
        const t = token(); db.adminSessions[t] = { at: now() }; await save();
        return send(res, 200, { ok: true }, { 'Set-Cookie': setCookie('spa', t, 7 * 86400) });
      }
      if (r.startsWith('admin/')) {
        if (!isAdmin(req)) return send(res, 403, { error: 'Admin only.' });

        if (r === 'admin/requests') return send(res, 200, { requests: db.requests.slice().sort((a, b) => b.created - a.created) });
        if (r === 'admin/users') return send(res, 200, { users: Object.values(db.users).map(publicUser) });

        if (r === 'admin/approve' && req.method === 'POST') {
          const q = db.requests.find((x) => x.id === b.id);
          if (!q || q.status !== 'pending') return send(res, 400, { error: 'Request not found or already handled.' });
          const u = db.users[q.userId];
          const start = Math.max(now(), u.premiumUntil || 0);
          u.premiumUntil = start + PLANS[q.plan].days * DAY;
          q.status = 'approved'; q.handled = now();
          await save(); return send(res, 200, { ok: true });
        }
        if (r === 'admin/reject' && req.method === 'POST') {
          const q = db.requests.find((x) => x.id === b.id);
          if (!q || q.status !== 'pending') return send(res, 400, { error: 'Request not found or already handled.' });
          q.status = 'rejected'; q.handled = now(); await save(); return send(res, 200, { ok: true });
        }
        if (r === 'admin/grant' && req.method === 'POST') { // manual grant by phone
          const u = Object.values(db.users).find((x) => x.phone === normPhone(b.phone));
          const days = Math.min(Math.max(parseInt(b.days, 10) || 0, 1), 3650);
          if (!u) return send(res, 404, { error: 'No member with that phone.' });
          u.premiumUntil = Math.max(now(), u.premiumUntil || 0) + days * DAY; await save();
          return send(res, 200, { ok: true });
        }
        if (r === 'admin/prediction' && req.method === 'POST') {
          const p = {
            id: id(), sport: String(b.sport || 'Football').slice(0, 30), league: String(b.league || '').slice(0, 60),
            match: String(b.match || '').slice(0, 100), pick: String(b.pick || '').slice(0, 100),
            odds: parseFloat(b.odds) || null, confidence: Math.min(Math.max(parseInt(b.confidence, 10) || 0, 0), 100),
            note: String(b.note || '').slice(0, 300), tier: b.tier === 'free' ? 'free' : 'premium',
            kickoff: Date.parse(b.kickoff) || now(), result: 'pending', created: now(),
          };
          if (!p.match || !p.pick) return send(res, 400, { error: 'Match and pick are required.' });
          db.predictions.push(p); await save(); return send(res, 200, { prediction: p });
        }
        if (r === 'admin/settle' && req.method === 'POST') {
          const p = db.predictions.find((x) => x.id === b.id);
          if (!p || !['win', 'loss', 'void', 'pending'].includes(b.result)) return send(res, 400, { error: 'Invalid.' });
          p.result = b.result; await save(); return send(res, 200, { ok: true });
        }
        if (r === 'admin/delete-prediction' && req.method === 'POST') {
          db.predictions = db.predictions.filter((x) => x.id !== b.id); await save(); return send(res, 200, { ok: true });
        }
      }
      return send(res, 404, { error: 'Not found' });
    }

    // static files
    let f = url.pathname === '/' ? '/index.html' : url.pathname;
    const file = path.join(__dirname, 'public', path.normalize(f).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: 'Server error' });
  }
});

(async () => {
  try {
    await initDatabase();
    server.listen(PORT, () => {
      console.log('SportPredict running on port ' + PORT + ' with Neon PostgreSQL');
      console.log('API-Football: ' + (API_FOOTBALL_KEY ? 'configured' : 'NOT CONFIGURED (set API_FOOTBALL_KEY on Render)'));
      if (ADMIN_PASSWORD === 'change-me-now') console.log('WARNING: set ADMIN_PASSWORD before going live.');
    });
  } catch (err) {
    console.error('Could not initialize PostgreSQL:', err);
    process.exit(1);
  }
})();