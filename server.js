'use strict';
// EUR/USD AI PRO - local server (no npm dependencies, Node 18+).
// Holds the API key, polls the market data provider, serves the dashboard.
// There is NO broker code and NO live-order path in this project.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { open: openDb } = require('./lib/db');
const { DEFAULTS, LIMITS, validateSettings } = require('./lib/analysis');
const { createPaper } = require('./lib/paper');
const { createEngine } = require('./lib/engine');
const backtest = require('./lib/backtest');
const telegram = require('./lib/telegram');
const { netReason } = require('./lib/net');
const { TF, isTf } = require('./lib/timeframes');
const { snapshot } = require('./lib/indicators');
const validation = require('./lib/validation');
const diagnostics = require('./lib/diagnostics');

const PUB = path.join(__dirname, 'public');
const HTML = 'text/html; charset=utf-8', JS = 'text/javascript; charset=utf-8';
const STATIC = {
  '/': ['index.html', HTML], '/setup': ['setup.html', HTML],
  '/reliability': ['reliability.html', HTML], '/reliability.js': ['reliability.js', JS], '/app.js': ['app.js', JS], '/setup.js': ['setup.js', JS],
  '/admin': ['admin.html', HTML], '/admin.js': ['admin.js', JS],
  '/diagnostics': ['diagnostics.html', HTML], '/diagnostics.js': ['diagnostics.js', JS],
};
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function loadDotEnv() {
  const f = path.join(__dirname, '.env');
  try {
    if (process.platform !== 'win32' && (fs.statSync(f).mode & 0o077)) console.warn('אזהרה: ל-.env יש הרשאות רחבות. הרץ: chmod 600 .env');
    for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch (_) { /* no .env: setup page explains */ }
}

function httpErr(status, msg) { const e = new Error(msg || String(status)); e.status = status; return e; }

function createApp(env, opts = {}) {
  const clock = opts.clock || Date.now;
  const cfg = {
    key: (env.TWELVEDATA_API_KEY || '').trim(),
    base: env.TWELVEDATA_BASE_URL || 'https://api.twelvedata.com',
    poll: Math.max(15, Number(env.POLL_SECONDS) || 120),
    timeout: Number(env.REQUEST_TIMEOUT_MS) || 8000,
    staleSec: Number(env.STALE_AFTER_SECONDS) || 600,
    // Explicit HOST wins. On a hosting platform (Render sets RENDER=true; NODE_ENV=production) bind all interfaces so the platform can reach the port; locally stay on loopback.
    host: env.HOST || (env.RENDER === 'true' || env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1'),
    port: env.PORT === '0' ? 0 : Number(env.PORT) || 3000,
    telegram: Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID),
    requireHttps: env.REQUIRE_HTTPS ? env.REQUIRE_HTTPS === '1' : env.RENDER === 'true',
    trustProxy: env.TRUST_PROXY ? env.TRUST_PROXY === '1' : env.RENDER === 'true',
    cspReportOnly: env.CSP_REPORT_ONLY === '1',
    auditDir: env.AUDIT_LOG_DIR || path.join(__dirname, 'logs'),
    dbPath: env.DB_PATH || path.join(__dirname, 'data', 'eurusd.db'),
    webhookSecret: (env.TRADINGVIEW_WEBHOOK_SECRET || '').trim(),
    crossUrl: env.CROSSCHECK_ENABLED === '0' ? '' : (env.CROSSCHECK_URL || 'https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD'),
    testReport: env.TEST_REPORT_PATH || '',
  };
  if (cfg.crossUrl) { const cu = new URL(cfg.crossUrl); if (cu.protocol !== 'https:' && !(cu.protocol === 'http:' && LOOPBACK.has(cu.hostname))) throw new Error('CROSSCHECK_URL חייב להיות https'); }
  if (cfg.webhookSecret && cfg.webhookSecret.length < 24) throw new Error('TRADINGVIEW_WEBHOOK_SECRET קצר מדי (מינימום 24 תווים אקראיים)');
  const tgCfg = telegram.config(env);
  // --- startup safety checks (fail closed) ---
  // Public demo guard: ON by default whenever the server is reachable beyond this machine. No login exists.
  cfg.adminToken = (env.ADMIN_TOKEN || '').trim();
  if (cfg.adminToken && cfg.adminToken.length < 32) throw new Error('ADMIN_TOKEN קצר מדי: נדרשות לפחות 32 תווים (npm run gen-admin-token)');
  cfg.demo = env.PUBLIC_DEMO ? env.PUBLIC_DEMO === '1' : !LOOPBACK.has(cfg.host);
  const bu = new URL(cfg.base);
  if (bu.protocol !== 'https:' && !(bu.protocol === 'http:' && LOOPBACK.has(bu.hostname))) throw new Error('TWELVEDATA_BASE_URL חייב להיות https (או localhost לבדיקות)');
  const allowedHosts = new Set([...LOOPBACK, ...[env.ALLOWED_HOSTS, env.RENDER_EXTERNAL_HOSTNAME].filter(Boolean).join(',').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)]);

  const st = { error: cfg.key ? null : 'חסר TWELVEDATA_API_KEY בקובץ .env', lastOkAt: null, lastAttemptAt: null, latencyMs: null, last: null, fails: 0 };
  const db = openDb(cfg.dbPath);
  const getSettings = () => ({ ...DEFAULTS, ...db.get('settings', {}) });
  const ctl = { halted: db.get('halted', false) === true };
  const tgState = { lastError: null, lastOkAt: null };
  function notify(type, title, body) {
    const id = db.notify(type, title, body);
    if (tgCfg.token && tgCfg.chatId && tgCfg.events.has(type)) {
      db.setTg(id, 'sending');
      telegram.send(tgCfg, `${title}\n${body || ''}`).then((r) => { try { db.setTg(id, r.ok ? 'sent' : 'failed: ' + r.error); } catch (_) { /* db closed */ } if (r.ok) tgState.lastOkAt = Date.now(); else { tgState.lastError = r.error; db.logError('telegram', r.error); } }).catch(() => {});
    }
    return id;
  }
  const paper = createPaper(db, getSettings);
  const engine = createEngine({ db, paper, getSettings, notify, isHalted: () => ctl.halted });
  const tfCache = new Map(), tfLast = new Map(), reqCounts = new Map(), seenIds = new Set();
  let timer = null, stopped = false, lastCrossReq = 0, lastTest = 0, lastTgTest = 0, lastBt = 0, auditBytes = 0;

  const scrub = (s) => {
    let o = String(s);
    if (cfg.key) for (const k of new Set([cfg.key, encodeURIComponent(cfg.key)])) o = o.split(k).join('***');
    return o;
  };

  // ---------------- market data ----------------
  function parse(j) {
    if (!j || !Array.isArray(j.values) || j.values.length === 0) throw new Error('התגובה מהספק לא כוללת נרות');
    return j.values.map((v) => {
      const dt = String(v.datetime), t = Date.parse((dt.length === 10 ? dt + 'T00:00:00' : dt.replace(' ', 'T')) + 'Z');
      const o = Number(v.open), h = Number(v.high), l = Number(v.low), c = Number(v.close);
      const ok = [t, o, h, l, c].every(Number.isFinite) && [o, h, l, c].every((x) => x > 0.5 && x < 2) && h >= l;
      if (!ok) throw new Error('נר לא תקין בתגובת הספק (ערכים חסרים או מחוץ לטווח הגיוני)');
      return { t: new Date(t).toISOString(), o, h, l, c };
    }).sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  }

  async function fetchSeries(n, interval = '5min') {
    const ac = new AbortController(), to = setTimeout(() => ac.abort(), cfg.timeout);
    try {
      const url = `${cfg.base}/time_series?symbol=EUR/USD&interval=${interval}&outputsize=${n}&timezone=UTC&apikey=${encodeURIComponent(cfg.key)}`;
      const r = await fetch(url, { signal: ac.signal, redirect: 'error' });
      const text = await r.text();
      let j;
      try { j = JSON.parse(text); } catch (_) { throw new Error(`תגובה לא תקינה מהספק (HTTP ${r.status})`); }
      if (j && j.status === 'error') throw new Error(`הספק החזיר שגיאה ${j.code || r.status}: ${String(j.message || 'ללא פירוט').slice(0, 200)}`);
      if (!r.ok) throw new Error(`HTTP ${r.status} מהספק`);
      return parse(j);
    } finally { clearTimeout(to); }
  }
  const explain = (e) => (e.name === 'AbortError' ? `הבקשה לספק חרגה מזמן ההמתנה (${cfg.timeout}ms)` : scrub(netReason(e) || e.message));
  async function pollOnce() {
    if (!cfg.key) return;
    st.lastAttemptAt = new Date().toISOString();
    const t0 = Date.now();
    try {
      const candles = await fetchSeries(100), lastC = candles[candles.length - 1];
      st.last = { candles, price: lastC.c, candleTime: lastC.t, fetchedAt: new Date().toISOString() };
      st.lastOkAt = st.last.fetchedAt; st.latencyMs = Date.now() - t0; st.error = null; st.fails = 0;
    } catch (e) { st.fails += 1; st.latencyMs = null; st.error = explain(e); try { db.logError('market-data', st.error); } catch (_) { /* db closed */ } }
    try { const v = view(); engine.onStatus(v.status, v.error); if (st.last && !st.error) engine.onMarket(st.last.candles, clock()); } catch (e) { console.error('engine error:', scrub(e && e.stack ? e.stack : e)); try { db.logError('engine', scrub(e && e.message)); } catch (_) { /* db closed */ } }
    maybeCrosscheck().catch(() => {});
  }

  // ---- validation state ----
  let lastCross = 0;
  async function runCrosscheck(force) {
    if (!cfg.crossUrl) return null; const v = view(), n = clock();
    if (!force && n - lastCross < 3600e3) return null; lastCross = n;
    const r = await validation.crosscheck({ url: cfg.crossUrl, ourPrice: v.usable ? v.price : NaN, timeout: cfg.timeout, now: n }); db.set('crosscheck', r);
    if (!r.ok) try { db.logError('crosscheck', r.error); } catch (_) { /* db closed */ } return r;
  }
  const maybeCrosscheck = () => (view().usable ? runCrosscheck(false) : Promise.resolve(null));
  function readTests() {
    const f = cfg.testReport || (cfg.dbPath === ':memory:' ? '' : path.join(path.dirname(cfg.dbPath), 'test-report.json'));
    try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return [j.at, j.tests, j.pass, j.fail].every(Number.isFinite) ? j : null; } catch (_) { return null; }
  }
  const validationReport = () => validation.build({ view: view(), db, settings: getSettings(), hist: db.get('validation_hist', null), crossRes: db.get('crosscheck', null), tests: readTests(), now: clock() });
  function view() {
    const now = clock(), L = st.last;
    let status;
    if (!cfg.key) status = 'not_configured';
    else if (st.error) status = 'error';
    else if (!L) status = 'connecting';
    else status = (now - Date.parse(L.candleTime)) / 1000 > cfg.staleSec ? 'stale' : 'connected';
    return {
      status, usable: status === 'connected', halted: ctl.halted, source: 'Twelve Data', symbol: 'EUR/USD', timeframe: 'M5',
      price: L ? L.price : null, candleTime: L ? L.candleTime : null, fetchedAt: L ? L.fetchedAt : null,
      ageSec: L ? Math.round((now - Date.parse(L.candleTime)) / 1000) : null, candles: L ? L.candles : [],
      error: status === 'stale' ? 'הנר האחרון ישן מדי. ייתכן שהשוק סגור (סוף שבוע) או שהספק מתעכב.' : st.error,
      pollSeconds: cfg.poll, staleAfterSeconds: cfg.staleSec, lastOkAt: st.lastOkAt, lastAttemptAt: st.lastAttemptAt, latencyMs: st.latencyMs,
      spread: null, spreadNote: 'הספק אינו מספק ביד/אסק. הסימולציה משתמשת בספרד מוערך שאתה מגדיר.', serverTime: new Date(now).toISOString(),
    };
  }

  function schedule() {
    if (stopped || !cfg.key) return;
    const delay = st.fails ? Math.min(cfg.poll * 2 ** st.fails, 600) : cfg.poll;
    timer = setTimeout(async () => { await pollOnce(); schedule(); }, delay * 1000);
  }

  // ---------------- http helpers ----------------
  const isHttps = (req) => Boolean(req.socket.encrypted) || (cfg.trustProxy && String(req.headers['x-forwarded-proto'] || '').split(',').pop().trim() === 'https');
  const clientIp = (req) => (cfg.trustProxy && req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',').pop().trim() : req.socket.remoteAddress) || '?';
  const hostOf = (req) => { const h = String(req.headers.host || '').toLowerCase(); return h.startsWith('[') ? h.slice(0, h.indexOf(']') + 1) : h.split(':')[0]; };

  const CSP = [
    "default-src 'none'", "script-src 'self' https://s3.tradingview.com", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:", "font-src 'self' data: https:", "connect-src 'self' https://*.tradingview.com wss://*.tradingview.com",
    'frame-src https://*.tradingview.com https://*.tradingview-widget.com', "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'", "object-src 'none'",
  ].join('; ');
  function secHeaders(res, req) {
    res.setHeader(cfg.cspReportOnly ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cache-Control', 'no-store');
    if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  const send = (res, code, obj, extra) => {
    res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, extra));
    res.end(JSON.stringify(obj));
  };
  function rate(key, limit, windowMs, map = reqCounts) {
    const now = Date.now();
    let e = map.get(key);
    if (!e || now > e.reset) { e = { n: 0, reset: now + windowMs }; map.set(key, e); }
    e.n += 1;
    return e.n <= limit;
  }
  function readBody(req, limit = 2048, anyType = false) {
    return new Promise((ok, bad) => {
      if (!anyType && !/^application\/json/i.test(req.headers['content-type'] || '')) return bad(httpErr(415, 'Content-Type must be application/json'));
      let n = 0, over = false; const ch = [];
      req.on('data', (c) => { n += c.length; if (n > limit) over = true; else ch.push(c); });
      req.on('end', () => {
        if (over) return bad(httpErr(413, 'Body too large'));
        let j;
        try { j = JSON.parse(Buffer.concat(ch).toString('utf8') || '{}'); } catch (_) { return bad(httpErr(400, 'Invalid JSON')); }
        if (!j || typeof j !== 'object' || Array.isArray(j)) return bad(httpErr(400, 'Expected JSON object'));
        ok(j);
      });
      req.on('error', () => bad(httpErr(400, 'Read error')));
    });
  }
  // ---------------- administrator session (owner only; separate from the webhook secret) ----------------
  // ADMIN_TOKEN is a long random secret kept in server env. Login sets an HttpOnly session cookie; the token is never echoed or stored in the page.
  const adminSessions = new Map(), adminFails = new Map(); let adminGlobalFails = { n: 0, reset: 0 };
  const cookieOf = (req, name) => { for (const p of String(req.headers.cookie || '').split(';')) { const [k, ...v] = p.trim().split('='); if (k === name) return v.join('='); } return null; };
  function isAdmin(req) {
    if (!cfg.adminToken) return false;
    const sid = cookieOf(req, 'adm'), s = sid && adminSessions.get(sid);
    if (!s) return false;
    if (Date.now() > s.exp) { adminSessions.delete(sid); return false; }
    return true;
  }
  // The administrator session unlocks ONLY the two historical-backtest actions (dashboard backtest, reliability historical validation); every other locked endpoint stays locked for everyone in the public demo.
  const ADMIN_ALLOWED = new Set(['/api/backtest', '/api/validation/run']);
  // Public demo: endpoints that change shared state or spend provider/Telegram quota are locked (HTTP 403) unless the administrator is signed in.
  const DEMO_LOCKED = new Set(['/api/sim/reset', '/api/settings', '/api/halt', '/api/events', '/api/events/delete', '/api/forward', '/api/validation/run', '/api/test/telegram', '/api/test/marketdata', '/api/backtest']);

  // ---------------- audit log of simulated actions ----------------
  function auditWrite(rec) {
    const line = JSON.stringify(Object.assign({ ts: new Date().toISOString() }, rec)) + '\n';
    if (auditBytes + line.length > 20 * 1024 * 1024) throw httpErr(507, 'Audit log size cap reached');
    fs.mkdirSync(cfg.auditDir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(path.join(cfg.auditDir, 'audit.log'), line, { mode: 0o600 });
    auditBytes += line.length;
  }
  // ---------------- TradingView webhook (disabled unless TRADINGVIEW_WEBHOOK_SECRET is set; NEVER executes anything) ----------------
  const digest = (x) => crypto.createHash('sha256').update(String(x)).digest();
  async function webhook(req, res) {
    if (!cfg.webhookSecret) { res.writeHead(404); return res.end('Not found'); }
    let b; try { b = await readBody(req, 1024, true); } catch (e) { return send(res, e.status || 400, { error: 'bad request' }); }
    const secretOk = typeof b.secret === 'string' && crypto.timingSafeEqual(digest(b.secret), digest(cfg.webhookSecret));
    if (!secretOk) return send(res, 401, { error: 'unauthorized' });
    const bad = (reason) => { db.addWebhook('-', 'rejected', reason, JSON.stringify({ ...b, secret: '***' })); return send(res, 422, { error: reason }); };
    const num = (x) => typeof x === 'number' && Number.isFinite(x) && x > 0.5 && x < 2;
    if (b.symbol !== 'EURUSD') return bad('symbol must be EURUSD'); if (String(b.tf) !== '5') return bad('tf must be 5');
    if (b.side !== 'BUY' && b.side !== 'SELL') return bad('side invalid'); if (![b.price, b.sl, b.tp].every(num)) return bad('price/sl/tp invalid');
    if (!(b.side === 'BUY' ? b.sl < b.price && b.price < b.tp : b.tp < b.price && b.price < b.sl)) return bad('levels inconsistent with side');
    const t = typeof b.time === 'string' ? Date.parse(b.time) : NaN; if (!Number.isFinite(t) || Math.abs(Date.now() - t) > 120000) return bad('time missing or stale (max 120s)');
    const dedupe = digest(`${b.side}|${b.time}|${b.price}`).toString('hex');
    if (db.webhookSeen(dedupe)) return send(res, 409, { error: 'duplicate' });
    db.addWebhook(dedupe, 'accepted', '', JSON.stringify({ ...b, secret: '***' }));
    notify('external_alert', `התראת TradingView: ${b.side}`, `מחיר ${b.price} · SL ${b.sl} · TP ${b.tp}. התראה חיצונית בלבד: לא בוצעה פעולה.`);
    return send(res, 200, { ok: true, executed: false });
  }

  // ---------------- request handler ----------------
  async function handle(req, res) {
    secHeaders(res, req);
    if (req.method === 'GET' && (req.url || '').split('?')[0] === '/healthz') { // unauthenticated liveness probe for the host platform: reveals nothing but up/down + DB reachability
      let dbOk = false; try { db.get('halted'); dbOk = true; } catch (_) { /* reported below */ }
      res.writeHead(dbOk ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify({ ok: dbOk }));
    }
    if (!allowedHosts.has(hostOf(req))) { res.writeHead(403); return res.end('Forbidden host'); }
    if (cfg.requireHttps && !isHttps(req)) { res.writeHead(403); return res.end('HTTPS required'); }
    const ip = clientIp(req), url = req.url.split('?')[0], method = req.method;
    if (!rate(ip, 300, 60000)) return send(res, 429, { error: 'יותר מדי בקשות' }, { 'Retry-After': '60' });

    if (method === 'POST' && url === '/webhooks/tradingview') return webhook(req, res);
    if (method === 'POST') { // CSRF: custom header forces a CORS preflight (never granted) + same-origin check
      if (req.headers['x-requested-with'] !== 'eurusd-ui') return send(res, 403, { error: 'CSRF: כותרת חסרה' });
      const o = req.headers.origin;
      if (o && o !== `${isHttps(req) ? 'https' : 'http'}://${req.headers.host}`) return send(res, 403, { error: 'CSRF: מקור לא תואם' });
    }

    if (method === 'POST' && url === '/api/admin/login') {
      if (!cfg.adminToken) return send(res, 404, { error: 'לא נמצא' });
      const n = Date.now(), f = adminFails.get(ip);
      if ((f && f.n >= 5 && n < f.reset) || (adminGlobalFails.n >= 30 && n < adminGlobalFails.reset)) return send(res, 429, { error: 'יותר מדי ניסיונות. נסה שוב מאוחר יותר.' }, { 'Retry-After': '900' });
      const b = await readBody(req);
      const tok = typeof b.token === 'string' && b.token.length <= 300 ? b.token : '';
      if (tok && crypto.timingSafeEqual(digest(tok), digest(cfg.adminToken))) {
        adminFails.delete(ip); auditWrite({ event: 'admin_login', ip });
        for (const [k, v] of adminSessions) if (n > v.exp) adminSessions.delete(k);
        if (adminSessions.size >= 20) adminSessions.delete(adminSessions.keys().next().value);
        const sid = crypto.randomBytes(32).toString('hex'); adminSessions.set(sid, { exp: n + 4 * 3600e3 });
        return send(res, 200, { ok: true }, { 'Set-Cookie': `adm=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=14400${isHttps(req) ? '; Secure' : ''}` });
      }
      if (!f || n > f.reset) adminFails.set(ip, { n: 1, reset: n + 900e3 }); else f.n += 1;
      if (n > adminGlobalFails.reset) adminGlobalFails = { n: 1, reset: n + 900e3 }; else adminGlobalFails.n += 1;
      auditWrite({ event: 'admin_login_failed', ip });
      return send(res, 401, { error: 'אסימון שגוי' });
    }
    if (method === 'POST' && url === '/api/admin/logout') {
      const sid = cookieOf(req, 'adm'); if (sid) adminSessions.delete(sid);
      return send(res, 200, { ok: true }, { 'Set-Cookie': 'adm=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
    }
    if (cfg.demo && method === 'POST' && DEMO_LOCKED.has(url)) {
      if (!(ADMIN_ALLOWED.has(url) && isAdmin(req))) {
        auditWrite({ event: 'demo_locked', url, ip });
        const adminHint = ADMIN_ALLOWED.has(url) && cfg.adminToken;
        return send(res, 403, { error: adminHint ? 'פעולה למנהל בלבד. היכנס בכתובת /admin' : 'מושבת בדמו הציבורי', demo: true, adminRequired: Boolean(adminHint) });
      }
      auditWrite({ event: 'admin_action', url, ip });
    }

    if (method === 'GET' && url === '/api/market') { const v = view(); return send(res, v.usable ? 200 : 503, v); }
    if (method === 'GET' && url === '/api/status') {
      const v = view();
      return send(res, 200, {
        demo: cfg.demo, admin: { enabled: Boolean(cfg.adminToken), signedIn: isAdmin(req) }, httpsRequired: cfg.requireHttps,
        marketData: { provider: 'Twelve Data', configured: Boolean(cfg.key), envVar: 'TWELVEDATA_API_KEY', status: v.status, error: v.error, lastOkAt: v.lastOkAt, lastAttemptAt: v.lastAttemptAt, latencyMs: v.latencyMs, pollSeconds: cfg.poll },
        tradingview: { needsKey: false, note: 'הגרף נטען בדפדפן מ-TradingView. הוא אינו מעביר נתונים לשרת.' },
        telegram: { configured: Boolean(tgCfg.token && tgCfg.chatId), implemented: true, envVars: ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'], lastError: tgState.lastError, lastOkAt: tgState.lastOkAt, events: [...tgCfg.events] },
        webhook: { enabled: Boolean(cfg.webhookSecret), path: '/webhooks/tradingview' },
        database: { ok: true, file: cfg.dbPath === ':memory:' ? ':memory:' : path.basename(cfg.dbPath) },
        halted: ctl.halted, serverTime: v.serverTime,
      });
    }
    if (method === 'POST' && url === '/api/test/marketdata') {
      if (!cfg.key) return send(res, 400, { ok: false, error: 'חסר TWELVEDATA_API_KEY בקובץ .env' });
      if (Date.now() - lastTest < 10000) return send(res, 429, { ok: false, error: 'המתן 10 שניות בין בדיקות (מגבלת קריאות של הספק)' });
      lastTest = Date.now(); await pollOnce();
      const v = view();
      return send(res, 200, { ok: v.status === 'connected', status: v.status, error: v.error, price: v.price, candleTime: v.candleTime, latencyMs: v.latencyMs });
    }
    if (method === 'POST' && url === '/api/halt') {
      const b = await readBody(req);
      if (typeof b.halted !== 'boolean') throw httpErr(400, 'halted חייב להיות boolean');
      ctl.halted = b.halted; db.set('halted', b.halted);
      auditWrite({ event: b.halted ? 'emergency_halt' : 'emergency_resume', ip });
      notify('halt', b.halted ? 'עצירת חירום הופעלה' : 'עצירת החירום בוטלה', 'עסקאות חדשות ' + (b.halted ? 'חסומות' : 'מותרות'));
      return send(res, 200, { halted: ctl.halted });
    }
    const ok = (o) => send(res, 200, o);
    if (method === 'GET' && url === '/api/candles') {
      const q = new URL(req.url, 'http://x').searchParams, tf = q.get('tf') || 'M5', n = q.get('n') === null ? 200 : Number(q.get('n'));
      if (!isTf(tf)) throw httpErr(400, 'tf חייב להיות אחד מ-' + Object.keys(TF).join(', '));
      if (!Number.isInteger(n) || n < 60 || n > 500) throw httpErr(400, 'n חייב להיות מספר שלם בין 60 ל-500');
      if (!cfg.key) return send(res, 503, { ok: false, tf, error: 'חסר TWELVEDATA_API_KEY בקובץ .env' });
      const ck = tf + ':' + n, hit = tfCache.get(ck), now = clock();
      if (hit && now - hit.at < TF[tf].ttl * 1000) return ok({ ...hit.body, cached: true });
      const gate = tfLast.get(tf); if (gate && Date.now() - gate < 5000) return send(res, 429, { ok: false, tf, error: 'בקשות תכופות מדי לאותו טווח זמן, נסה שוב בעוד כמה שניות' });
      tfLast.set(tf, Date.now());
      let cs; try { cs = await fetchSeries(n, TF[tf].iv); } catch (e) { return send(res, 502, { ok: false, tf, error: explain(e) }); }
      cs = cs.filter((c) => Date.parse(c.t) + TF[tf].ms <= now);
      if (cs.length < 30) return send(res, 502, { ok: false, tf, error: 'התקבלו מעט מדי נרות סגורים מהספק' });
      const body = { ok: true, tf, source: 'Twelve Data', fetchedAt: new Date(now).toISOString(), candles: cs, indicators: snapshot(cs), closedOnly: true, cached: false };
      tfCache.set(ck, { at: now, body }); if (tfCache.size > 40) tfCache.delete(tfCache.keys().next().value);
      return ok(body);
    }
    if (method === 'GET' && url === '/api/health') {
      const v = view(), n = clock();
      return ok({ server: { ok: true, uptimeSec: Math.round(process.uptime()), node: process.version }, marketData: { status: v.status, error: v.error, ageSec: v.ageSec, lastOkAt: v.lastOkAt, latencyMs: v.latencyMs, failures: st.fails },
        database: { ok: (() => { try { db.get('halted'); return true; } catch (_) { return false; } })() }, analysis: { lastDecisionAt: (db.latestDecision() || {}).ts || null, lastCandle: (db.latestDecision() || {}).candleTime || null },
        telegram: { configured: Boolean(tgCfg.token && tgCfg.chatId), lastError: tgState.lastError }, halted: ctl.halted, webhook: Boolean(cfg.webhookSecret), serverTime: new Date(n).toISOString() });
    }
    if (method === 'GET' && url === '/api/validation/trades') return ok(diagnostics.report(db.get('validation_hist', null)));
    if (method === 'GET' && url === '/api/validation') return ok({ ...validationReport(), forward: { auto: db.get('forward_auto', false) === true, startedAt: db.get('forward_start', null) }, crosscheckConfigured: Boolean(cfg.crossUrl) });
    if (method === 'POST' && url === '/api/validation/crosscheck') {
      if (!cfg.crossUrl) throw httpErr(400, 'ההשוואה למקור עצמאי כבויה (CROSSCHECK_ENABLED=0)'); if (Date.now() - lastCrossReq < 30000) throw httpErr(429, 'המתן 30 שניות בין השוואות');
      lastCrossReq = Date.now(); return ok(await runCrosscheck(true));
    }
    if (method === 'POST' && url === '/api/validation/run') {
      const b = await readBody(req);
      if (!Number.isInteger(b.candles) || b.candles < 1000 || b.candles > 5000) throw httpErr(400, 'candles חייב להיות מספר שלם בין 1000 ל-5000');
      if (!cfg.key) throw httpErr(400, 'חסר TWELVEDATA_API_KEY. אפשר גם להריץ npm run validate -- file.csv');
      if (Date.now() - lastBt < 60000) throw httpErr(429, 'המתן דקה בין בדיקות היסטוריות (מגבלת קריאות של הספק)'); lastBt = Date.now();
      let cs; try { cs = (await fetchSeries(b.candles)).filter((c) => Date.parse(c.t) + 300000 <= clock()); } catch (e) { throw httpErr(502, 'משיכת נתונים היסטוריים נכשלה: ' + explain(e)); }
      let split; try { split = validation.splitRun(cs, getSettings()); } catch (e) { throw httpErr(422, e.message); }
      db.set('validation_hist', { at: clock(), source: 'Twelve Data', candles: cs.length, split }); auditWrite({ event: 'validation_run', candles: cs.length, ip }); return ok(validationReport());
    }
    if (method === 'POST' && url === '/api/forward') {
      const b = await readBody(req); if (typeof b.enabled !== 'boolean') throw httpErr(400, 'enabled חייב להיות boolean');
      db.set('forward_auto', b.enabled); if (b.enabled && !db.get('forward_start', null)) db.set('forward_start', clock());
      auditWrite({ event: b.enabled ? 'forward_on' : 'forward_off', ip }); notify('forward', b.enabled ? 'בדיקה קדימה הופעלה (עסקאות נייר אוטומטיות)' : 'בדיקה קדימה כובתה', 'סימולציה בלבד'); return ok({ auto: b.enabled, startedAt: db.get('forward_start', null) });
    }
    if (method === 'GET' && url === '/api/decision') return ok({ decision: db.latestDecision(), now: clock() });
    if (method === 'GET' && url === '/api/decisions') return ok({ decisions: db.recentDecisions(30) });
    if (method === 'POST' && (url === '/api/decision/approve' || url === '/api/decision/reject')) {
      const b = await readBody(req);
      if (typeof b.id !== 'string' || !/^d\d{6,12}$/.test(b.id)) throw httpErr(400, 'id לא תקין');
      const v = view(), appr = url.endsWith('approve');
      const r = appr ? engine.approve(b.id, { price: v.usable ? v.price : NaN, now: clock() }) : engine.reject(b.id);
      auditWrite({ event: appr ? 'sim_approve' : 'sim_reject', id: b.id, ok: r.ok, error: r.error, ip });
      return send(res, r.ok ? 200 : 409, r.ok ? { ok: true } : { ok: false, error: r.error });
    }
    if (method === 'GET' && url === '/api/sim') return ok({ ...paper.view(), settings: getSettings(), halted: ctl.halted });
    if (method === 'POST' && url === '/api/sim/close') {
      const v = view(), r = paper.closeManual({ price: v.usable ? v.price : NaN, now: clock() });
      if (r.ok) notify('trade_close', `עסקה #${r.closed.id} נסגרה ידנית`, `${r.closed.side} · ${r.closed.pnl.toFixed(2)}$`);
      auditWrite({ event: 'sim_close_manual', ok: r.ok, error: r.error, ip });
      return send(res, r.ok ? 200 : 409, r.ok ? { ok: true } : { ok: false, error: r.error });
    }
    if (method === 'POST' && url === '/api/sim/reset') {
      const b = await readBody(req); if (b.confirm !== true) throw httpErr(400, 'נדרש confirm:true');
      paper.reset(); auditWrite({ event: 'sim_reset', ip }); return ok({ ok: true });
    }
    if (method === 'GET' && url === '/api/settings') return ok({ settings: getSettings(), limits: LIMITS });
    if (method === 'POST' && url === '/api/settings') {
      let patch; try { patch = validateSettings(await readBody(req)); } catch (e) { throw httpErr(e.status || 400, e.message); }
      const merged = { ...getSettings(), ...patch };
      if (merged.minStopPips >= merged.maxStopPips) throw httpErr(400, 'minStopPips חייב להיות קטן מ-maxStopPips');
      db.set('settings', { ...db.get('settings', {}), ...patch }); auditWrite({ event: 'settings_change', patch, ip }); return ok({ settings: getSettings() });
    }
    if (method === 'GET' && url === '/api/notifications') return ok({ notifications: db.notifications(60) });
    if (method === 'GET' && url === '/api/events') return ok({ events: db.events(clock() - 3600e3, clock() + 14 * 864e5), lastEntry: db.lastEventEntry() });
    if (method === 'POST' && url === '/api/events') {
      const b = await readBody(req), ts = Date.parse(b.ts), n = clock();
      if (!Number.isFinite(ts) || ts < n - 864e5 || ts > n + 60 * 864e5) throw httpErr(400, 'תאריך האירוע לא תקין (עד 60 יום קדימה)');
      if (typeof b.title !== 'string' || !b.title.trim() || b.title.length > 100) throw httpErr(400, 'כותרת לא תקינה (1–100 תווים)');
      if (!['high', 'medium', 'low'].includes(b.impact)) throw httpErr(400, 'impact חייב להיות high/medium/low');
      return ok({ id: db.addEvent(ts, b.title.trim(), b.impact, n) });
    }
    if (method === 'POST' && url === '/api/events/delete') { const b = await readBody(req); if (!Number.isInteger(b.id)) throw httpErr(400, 'id לא תקין'); db.delEvent(b.id); return ok({ ok: true }); }
    if (method === 'GET' && url === '/api/backtest') return ok({ backtests: db.backtests(3) });
    if (method === 'POST' && url === '/api/backtest') {
      const b = await readBody(req);
      if (!Number.isInteger(b.candles) || b.candles < 150 || b.candles > 5000) throw httpErr(400, 'candles חייב להיות מספר שלם בין 150 ל-5000');
      if (!cfg.key) throw httpErr(400, 'חסר TWELVEDATA_API_KEY. אפשר גם להריץ npm run backtest -- file.csv');
      if (Date.now() - lastBt < 60000) throw httpErr(429, 'המתן דקה בין בדיקות היסטוריות (מגבלת קריאות של הספק)');
      lastBt = Date.now(); let cs;
      try { cs = (await fetchSeries(b.candles)).filter((c) => Date.parse(c.t) + 300000 <= clock()); } catch (e) { throw httpErr(502, 'משיכת נתונים היסטוריים נכשלה: ' + explain(e)); }
      let r; try { r = backtest.run(cs, getSettings()); } catch (e) { throw httpErr(422, e.message); }
      r.source = 'Twelve Data'; r.id = db.saveBacktest({ candles: b.candles }, r); return ok(r);
    }
    if (method === 'POST' && url === '/api/test/telegram') {
      if (!tgCfg.token || !tgCfg.chatId) return send(res, 400, { ok: false, error: 'חסרים TELEGRAM_BOT_TOKEN ו-TELEGRAM_CHAT_ID ב-.env' });
      if (Date.now() - lastTgTest < 10000) return send(res, 429, { ok: false, error: 'המתן 10 שניות בין בדיקות' });
      lastTgTest = Date.now(); const r = await telegram.send(tgCfg, 'EUR/USD AI PRO: הודעת בדיקה');
      if (r.ok) tgState.lastOkAt = Date.now(); else tgState.lastError = r.error; return send(res, 200, r);
    }
    if (method === 'GET' && STATIC[url]) {
      const [file, type] = STATIC[url];
      return fs.readFile(path.join(PUB, file), (err, data) => {
        if (err) { res.writeHead(500); return res.end('Missing file'); }
        res.writeHead(200, { 'Content-Type': type }); res.end(data);
      });
    }
    res.writeHead(404); res.end('Not found');
  }

  const server = http.createServer(async (req, res) => {
    try { await handle(req, res); } catch (e) {
      const status = e && e.status ? e.status : 500;
      if (status === 500) console.error('internal error:', scrub(e && e.stack ? e.stack : e));
      if (!res.headersSent) send(res, status, { error: status === 500 ? 'שגיאת שרת פנימית' : e.message }, status === 413 ? { Connection: 'close' } : undefined);
      else res.end();
    }
  });
  server.requestTimeout = 15000; server.headersTimeout = 10000; server.keepAliveTimeout = 5000;
  const gc = setInterval(() => { const n = Date.now(); for (const [k, v] of reqCounts) if (n > v.reset) reqCounts.delete(k); for (const [k, v] of adminFails) if (n > v.reset) adminFails.delete(k); for (const [k, v] of adminSessions) if (n > v.exp) adminSessions.delete(k); }, 60000);
  gc.unref();

  return {
    cfg, server, pollOnce, view, db, engine, paper, getSettings,
    async start() { await new Promise((ok) => server.listen(cfg.port, cfg.host, ok)); pollOnce().then(schedule); return server.address().port; },
    stop() { stopped = true; clearTimeout(timer); clearInterval(gc); if (server.closeAllConnections) server.closeAllConnections(); return new Promise((ok) => server.close(() => { try { db.close(); } catch (_) { /* already closed */ } ok(); })); },
  };
}

module.exports = { createApp };

if (require.main === module) {
  process.on('unhandledRejection', (e) => console.error('unhandledRejection:', e && e.message));
  try { process.umask(0o077); } catch (_) { /* not supported on this platform */ }
  loadDotEnv();
  let app;
  try { app = createApp(process.env); } catch (e) { console.error(e.message); process.exit(1); }
  app.start().then((port) => {
    console.log(`EUR/USD AI PRO: http://${app.cfg.host}:${port}`);
    console.log(app.cfg.demo ? 'מצב דמו ציבורי: פעיל (צפייה פתוחה; פעולות כתיבה ושימוש במכסות ל-/admin בלבד' + (app.cfg.adminToken ? ')' : ', ADMIN_TOKEN לא הוגדר: הכל נעול)') : 'מצב מקומי: כל הפעולות פתוחות (HOST מקומי)');
    if (!app.cfg.key) console.log(`חסר מפתח נתוני שוק. פתח http://localhost:${port}/setup`);
  });
}
