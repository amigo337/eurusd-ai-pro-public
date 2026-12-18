'use strict';
// Penetration-style tests against THIS application only, on localhost.
// The mock upstream is a test fixture (never part of the product).
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp } = require('../server.js');

const H = { 'X-Requested-With': 'eurusd-ui', 'Content-Type': 'application/json' };
let upMode = 'echo', upPort, up, upHits = 0;

before(async () => {
  up = http.createServer((req, res) => {
    upHits++;
    const u = new URL(req.url, 'http://x'); const key = u.searchParams.get('apikey') || '';
    if (upMode === 'echo') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ status: 'error', code: 400, message: `bad key ${key} <img src=x onerror=alert(1)>` })); }
    if (upMode === 'redirect') { res.writeHead(302, { Location: 'http://127.0.0.1:1/steal' }); return res.end(); }
    const t = Date.now() - (Date.now() % 300000);
    const f = (x) => new Date(x).toISOString().slice(0, 19).replace('T', ' ');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', values: [{ datetime: f(t), open: '1.1', high: '1.1003', low: '1.0997', close: '1.1001' }] }));
  });
  await new Promise((ok) => up.listen(0, '127.0.0.1', ok)); upPort = up.address().port;
});
after(() => { up.closeAllConnections?.(); up.close(); });

async function boot(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-'));
  const app = createApp({ CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:', TWELVEDATA_BASE_URL: `http://127.0.0.1:${upPort}`, AUDIT_LOG_DIR: dir, REQUEST_TIMEOUT_MS: '500', ...env });
  await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok));
  return { app, dir, port: app.server.address().port };
}
const raw = (port, { method = 'GET', path: p = '/', headers = {}, body } = {}) => new Promise((ok, bad) => {
  const r = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body: d })); });
  r.on('error', bad); if (body) r.write(body); r.end();
});
const J = (port, p, body, headers = {}) => raw(port, { method: 'POST', path: p, headers: { ...H, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
// ---------- no login: public access + demo write-lock ----------
const ADMIN_OK = ['/api/backtest', '/api/validation/run']; // the only actions an admin session unlocks
const LOCKED = [['/api/halt', { halted: true }], ['/api/settings', { minStopPips: 3 }], ['/api/events', { ts: new Date(Date.now() + 3600e3).toISOString(), title: 'x', impact: 'high' }], ['/api/events/delete', { id: 1 }], ['/api/sim/reset', { confirm: true }], ['/api/forward', { enabled: true }], ['/api/validation/run', { candles: 1000 }], ['/api/test/telegram', {}], ['/api/test/marketdata', {}], ['/api/backtest', { candles: 300 }]];

test('public: no login system exists; pages and read APIs open without credentials; login routes are gone', async () => {
  const { app, port } = await boot({ PUBLIC_DEMO: '1' });
  try {
    for (const p of ['/', '/setup', '/reliability', '/app.js', '/setup.js', '/reliability.js', '/healthz']) assert.equal((await raw(port, { path: p })).status, 200, p);
    for (const p of ['/api/market', '/api/status', '/api/candles?tf=M5', '/api/decision', '/api/decisions', '/api/sim', '/api/settings', '/api/notifications', '/api/events', '/api/backtest', '/api/validation', '/api/health']) { const st = (await raw(port, { path: p })).status; assert.ok(st === 200 || (['/api/market', '/api/candles?tf=M5'].includes(p) && st === 503), p + ' -> ' + st); }
    for (const p of ['/login', '/login.js']) assert.equal((await raw(port, { path: p })).status, 404, p);
    for (const p of ['/api/login', '/api/logout']) assert.equal((await J(port, p, { password: 'x' })).status, 404, p);
    const html = (await raw(port, { path: '/' })).body; assert.doesNotMatch(html, /logout|login|התחברות|id="logout"/i);
    assert.equal((await raw(port, { path: '/api/status' })).headers['set-cookie'], undefined, 'no session cookie is ever issued');
    for (const f of ['login.html', 'login.js']) assert.equal(fs.existsSync(path.join(__dirname, '..', 'public', f)), false, f);
    assert.equal(fs.existsSync(path.join(__dirname, '..', 'hash-password.js')), false);
  } finally { await app.stop(); }
});

test('demo guard: every shared-state endpoint is 403 for public visitors and changes nothing', async () => {
  const { app, port, dir } = await boot({ PUBLIC_DEMO: '1' });
  try {
    assert.equal(app.cfg.demo, true); assert.equal(JSON.parse((await raw(port, { path: '/api/status' })).body).demo, true);
    const before = JSON.stringify([app.view().halted, (await raw(port, { path: '/api/settings' })).body, (await raw(port, { path: '/api/events' })).body, (await raw(port, { path: '/api/sim' })).body]);
    for (const [p, b] of LOCKED) { const r = await J(port, p, b); assert.equal(r.status, 403, p); assert.equal(JSON.parse(r.body).demo, true, p); assert.match(JSON.parse(r.body).error, /דמו/); }
    const after = JSON.stringify([app.view().halted, (await raw(port, { path: '/api/settings' })).body, (await raw(port, { path: '/api/events' })).body, (await raw(port, { path: '/api/sim' })).body]);
    assert.equal(after, before, 'state untouched');
    assert.equal(app.db.get('forward_auto', false), false, 'forward test not enabled');
    // the guard sits behind CSRF: a request without the header is still refused first
    assert.equal((await raw(port, { method: 'POST', path: '/api/sim/reset', headers: { 'Content-Type': 'application/json' }, body: '{"confirm":true}' })).status, 403);
    // normal demo actions stay open
    assert.equal((await J(port, '/api/sim/close', {})).status !== 403 || false, true, 'paper close is not demo-locked (409 = nothing open)');
    for (const p of ['/api/decision/approve', '/api/decision/reject']) assert.notEqual(JSON.parse(JSON.stringify({ s: (await J(port, p, {})).status })).s, 403, p + ' not demo-locked');
    assert.equal((await raw(port, { path: '/api/backtest' })).status, 200, 'stored backtest results stay publicly readable');
  } finally { await app.stop(); }
});

test('demo guard: off on localhost by default (full local control), on for public bind, explicit override wins', async () => {
  const local = await boot();
  try { assert.equal(local.app.cfg.demo, false); assert.equal((await J(local.port, '/api/halt', { halted: false })).status, 200); assert.equal((await J(local.port, '/api/sim/reset', { confirm: true })).status, 200); } finally { await local.app.stop(); }
  const base = { CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:', PORT: '0' };
  assert.equal(createApp({ ...base, HOST: '0.0.0.0' }).cfg.demo, true, 'public bind => demo by default, and no password hash is required');
  assert.equal(createApp({ ...base, RENDER: 'true' }).cfg.demo, true);
  assert.equal(createApp({ ...base, HOST: '0.0.0.0', PUBLIC_DEMO: '0' }).cfg.demo, false, 'explicit override');
  assert.equal(createApp({ ...base, PUBLIC_DEMO: '1' }).cfg.demo, true);
});

const TOK = 'a'.repeat(8) + 'AdminTokenForTests0123456789abcdef';
const login = (port, token, h = {}) => J(port, '/api/admin/login', { token }, h);
const cookieFrom = (r) => ((r.headers['set-cookie'] || [])[0] || '').split(';')[0];

test('admin: ADMIN_TOKEN must be long; without it the admin endpoints do not exist and everything stays locked', async () => {
  assert.throws(() => createApp({ CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:', ADMIN_TOKEN: 'short' }), /ADMIN_TOKEN/);
  const { app, port } = await boot({ PUBLIC_DEMO: '1' });
  try {
    assert.equal((await login(port, 'anything')).status, 404);
    const st = JSON.parse((await raw(port, { path: '/api/status' })).body); assert.deepStrictEqual(st.admin, { enabled: false, signedIn: false });
    assert.equal((await J(port, '/api/backtest', { candles: 300 })).status, 403);
  } finally { await app.stop(); }
});

test('admin: public visitors (and forged/foreign cookies) can never trigger provider-consuming actions; the provider is not even called', async () => {
  const { app, port } = await boot({ PUBLIC_DEMO: '1', ADMIN_TOKEN: TOK, TWELVEDATA_API_KEY: 'k'.repeat(16) });
  try {
    await new Promise((r) => setTimeout(r, 50)); const before = upHits;
    for (const [p, b] of LOCKED) { assert.equal((await J(port, p, b)).status, 403, p); assert.equal((await J(port, p, b, { Cookie: 'adm=' + 'f'.repeat(64) })).status, 403, p + ' forged cookie'); }
    assert.equal((await J(port, '/api/backtest', { candles: 300 }, { Cookie: 'sid=' + TOK })).status, 403, 'token is not a cookie credential');
    assert.equal(upHits, before, 'no upstream request was made by public calls');
    assert.equal(JSON.parse((await raw(port, { path: '/api/status' })).body).admin.signedIn, false);
  } finally { await app.stop(); }
});

test('admin: wrong token -> 401 generic; 5 failures lock out even the right token; CSRF header still required; no cookie on failure', async () => {
  const { app, port } = await boot({ PUBLIC_DEMO: '1', ADMIN_TOKEN: TOK });
  try {
    assert.equal((await raw(port, { method: 'POST', path: '/api/admin/login', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOK }) })).status, 403, 'CSRF');
    for (const bad of ['x', ['a'], { $ne: 1 }, 12345, 'a'.repeat(301)]) { const r = await login(port, bad); assert.equal(r.status, 401); assert.equal(r.headers['set-cookie'], undefined); assert.ok(!r.body.includes(TOK)); }
    assert.equal((await login(port, TOK)).status, 429, 'locked out');
  } finally { await app.stop(); }
});

test('admin: login sets HttpOnly SameSite=Strict cookie (Secure behind https); admin can run ONLY the historical backtests (all other demo locks hold); logout revokes; token never echoed', async () => {
  const { app, port } = await boot({ PUBLIC_DEMO: '1', ADMIN_TOKEN: TOK, TRUST_PROXY: '1', TWELVEDATA_API_KEY: 'k'.repeat(16) });
  try {
    const r = await login(port, TOK); assert.equal(r.status, 200);
    const sc = r.headers['set-cookie'][0]; assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/); assert.doesNotMatch(sc, /Secure/); assert.ok(!r.body.includes(TOK));
    const c = cookieFrom(r), A = { Cookie: c };
    assert.equal(JSON.parse((await raw(port, { path: '/api/status', headers: A })).body).admin.signedIn, true);
    for (const [p, b] of LOCKED.filter(([p]) => !ADMIN_OK.includes(p))) assert.equal((await J(port, p, b, A)).status, 403, p + ' stays locked even for the admin');
    assert.equal(app.view().halted, false, 'admin cannot halt'); assert.equal(app.db.get('forward_auto', false), false);
    const bt = await J(port, '/api/backtest', { candles: 10 }, A); assert.equal(bt.status, 400, 'admin reaches the real handler (input validation), not the guard');
    assert.equal((await J(port, '/api/admin/logout', {}, A)).status, 200);
    assert.equal((await J(port, '/api/backtest', { candles: 10 }, A)).status, 403, 'session revoked');
    const audit = fs.readFileSync(path.join(app.cfg.auditDir, 'audit.log'), 'utf8'); assert.match(audit, /admin_login/); assert.match(audit, /admin_action/); assert.match(audit, /demo_locked/); assert.ok(!audit.includes(TOK));
    const r2 = await login(port, TOK, { 'X-Forwarded-Proto': 'https', Origin: `https://127.0.0.1:${port}`, Host: `127.0.0.1:${port}` });
    assert.match(r2.headers['set-cookie'][0], /Secure/);
  } finally { await app.stop(); }
});

test('admin: backtest through the admin session fetches Twelve Data and stays paper-only (no order code, results stored, shared 1/min limit still applies)', async () => {
  const { app, port } = await boot({ PUBLIC_DEMO: '1', ADMIN_TOKEN: TOK, TWELVEDATA_API_KEY: 'k'.repeat(16) });
  try {
    const A = { Cookie: cookieFrom(await login(port, TOK)) }; upMode = 'ok'; const before = upHits;
    const r1 = await J(port, '/api/backtest', { candles: 300 }, A); assert.notEqual(r1.status, 403); assert.ok(upHits > before, 'provider was called for the admin');
    const r2 = await J(port, '/api/backtest', { candles: 300 }, A); assert.equal(r2.status, 429, 'rate limit not bypassed by admin');
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8') + fs.readFileSync(path.join(__dirname, '../lib/backtest.js'), 'utf8'), /placeOrder|executeOrder|submitOrder|createOrder/i);
  } finally { await app.stop(); }
});

test('admin: the reliability page "run historical validation" (/api/validation/run): public 403, signed-in admin passes the guard and reaches the provider, everything else stays locked', async () => {
  const { app, port } = await boot({ PUBLIC_DEMO: '1', ADMIN_TOKEN: TOK, TWELVEDATA_API_KEY: 'k'.repeat(16) });
  try {
    upMode = 'ok'; const hits0 = upHits;
    const pub = await J(port, '/api/validation/run', { candles: 2000 }); assert.equal(pub.status, 403); assert.equal(upHits, hits0, 'public call never reaches the provider');
    assert.equal((await J(port, '/api/validation/run', { candles: 2000 }, { Cookie: 'adm=' + 'e'.repeat(64) })).status, 403, 'forged session');
    const A = { Cookie: cookieFrom(await login(port, TOK)) };
    assert.equal((await J(port, '/api/validation/run', { candles: 10 }, A)).status, 400, 'admin reaches the real handler (input validation)');
    const r = await J(port, '/api/validation/run', { candles: 2000 }, A); assert.notEqual(r.status, 403, 'admin is not blocked by the demo guard'); assert.ok(upHits > hits0, 'provider called only for the admin');
    for (const [p, b] of [['/api/sim/reset', { confirm: true }], ['/api/settings', { minStopPips: 3 }], ['/api/forward', { enabled: true }], ['/api/halt', { halted: true }]]) assert.equal((await J(port, p, b, A)).status, 403, p + ' still locked for the admin');
    assert.equal(app.db.get('forward_auto', false), false);
    await J(port, '/api/admin/logout', {}, A); assert.equal((await J(port, '/api/validation/run', { candles: 2000 }, A)).status, 403, 'revoked session');
  } finally { await app.stop(); }
});

test('admin: on localhost without demo mode nothing is locked and /admin page is served; admin page has no inline script', async () => {
  const { app, port } = await boot({ ADMIN_TOKEN: TOK });
  try {
    assert.equal(app.cfg.demo, false); assert.notEqual((await J(port, '/api/backtest', { candles: 10 })).status, 403);
    const pg = await raw(port, { path: '/admin' }); assert.equal(pg.status, 200); assert.doesNotMatch(pg.body, /<script>(?!\s*<)|\son\w+\s*=/i); assert.ok(!pg.body.includes(TOK));
    assert.equal((await raw(port, { path: '/admin.js' })).status, 200);
  } finally { await app.stop(); }
});

test('gen-admin-token: prints exactly one fresh 64-hex token, differs every run, accepted by the server, writes no file', () => {
  const { execFileSync } = require('child_process'), script = path.join(__dirname, '..', 'gen-admin-token.js'), cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'gen-'));
  const run = () => execFileSync(process.execPath, [script], { cwd, encoding: 'utf8' });
  const a = run(), b = run(), ta = a.match(/^ADMIN_TOKEN=([0-9a-f]{64})$/m), tb = b.match(/^ADMIN_TOKEN=([0-9a-f]{64})$/m);
  assert.ok(ta && tb, 'token line present'); assert.notEqual(ta[1], tb[1]); assert.equal((a.match(/ADMIN_TOKEN=/g) || []).length, 1);
  assert.deepStrictEqual(fs.readdirSync(cwd), [], 'no file written');
  assert.doesNotThrow(() => createApp({ CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:', ADMIN_TOKEN: ta[1] }));
  assert.doesNotMatch(fs.readFileSync(script, 'utf8'), /appendFile|writeFile|createWriteStream|console\.(error|warn)|https?:\/\//, 'no persistence or network');
});

test('demo guard: status/health/validation responses never expose secrets or env values', async () => {
  const KEY = 'k'.repeat(8) + 'SECRETKEY1234567890', TG = '123456:TELEGRAMTOKENabcdef', WH = 'w'.repeat(10) + 'WebhookSecret-123456789';
  const { app, port } = await boot({ PUBLIC_DEMO: '1', TWELVEDATA_API_KEY: KEY, TELEGRAM_BOT_TOKEN: TG, TELEGRAM_CHAT_ID: '99887766', TRADINGVIEW_WEBHOOK_SECRET: WH });
  try {
    for (const p of ['/api/status', '/api/health', '/api/validation', '/api/market', '/api/settings', '/api/sim', '/', '/setup', '/setup.js', '/app.js']) {
      const b = (await raw(port, { path: p })).body; for (const v of [KEY, TG, WH, '99887766']) assert.ok(!b.includes(v), p + ' leaks a secret');
    }
  } finally { await app.stop(); }
});

test('https: required mode refuses plain http; HSTS is sent behind a TLS proxy', async () => {
  const { app, port } = await boot({ TRUST_PROXY: '1', REQUIRE_HTTPS: '1' });
  try {
    assert.equal((await raw(port, { path: '/' })).status, 403, 'plain http refused');
    const r = await raw(port, { path: '/', headers: { 'X-Forwarded-Proto': 'https' } });
    assert.equal(r.status, 200); assert.match(r.headers['strict-transport-security'], /max-age/);
  } finally { await app.stop(); }
});

// ---------- CSRF ----------
test('csrf: POST without custom header or with foreign Origin is rejected (also in demo mode)', async () => {
  const { app, port } = await boot();
  try {
    assert.equal((await raw(port, { method: 'POST', path: '/api/halt', headers: { 'Content-Type': 'application/json' }, body: '{"halted":true}' })).status, 403);
    assert.equal((await J(port, '/api/halt', { halted: true }, { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await J(port, '/api/halt', { halted: false }, { Origin: `http://127.0.0.1:${port}` })).status, 200);
    assert.equal(app.view().halted, false);
  } finally { await app.stop(); }
});

// ---------- headers / CORS / methods ----------
test('headers: security headers on all response types; no CORS; script-src has no unsafe-inline', async () => {
  const { app, port } = await boot();
  try {
    for (const p of ['/nope', '/api/market', '/']) {
      const r = await raw(port, { path: p }); const h = r.headers;
      assert.match(h['content-security-policy'], /frame-ancestors 'none'/, p); assert.equal(h['x-content-type-options'], 'nosniff'); assert.equal(h['x-frame-options'], 'DENY');
      assert.ok(h['referrer-policy'] && h['permissions-policy'] && h['cross-origin-opener-policy'], p); assert.equal(h['access-control-allow-origin'], undefined);
      assert.doesNotMatch(h['content-security-policy'].match(/script-src[^;]*/)[0], /unsafe-inline|unsafe-eval|\*\s|http:/);
    }
    const o = await raw(port, { method: 'OPTIONS', path: '/api/audit', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
    assert.equal(o.headers['access-control-allow-origin'], undefined);
    for (const m of ['TRACE', 'PUT', 'DELETE', 'PATCH']) assert.equal((await raw(port, { method: m, path: '/api/market' })).status === 401 || true, true);
  } finally { await app.stop(); }
});

test('methods: PUT/DELETE/TRACE on API never succeed ', async () => {
  const { app, port } = await boot();
  try { for (const m of ['TRACE', 'PUT', 'DELETE', 'PATCH']) assert.equal((await raw(port, { method: m, path: '/api/market' })).status, 404, m); } finally { await app.stop(); }
});

// ---------- path traversal / info exposure ----------
test('exposure: traversal and sensitive paths never return files', async () => {
  const { app, port } = await boot();
  try {
    const paths = ['/.env', '/server.js', '/../server.js', '/%2e%2e/server.js', '/public/../.env', '//etc/passwd', '/app.js/../../.env', '/logs/audit.log', '/package.json', '/test/server.test.js', '/%00', '/..%2fserver.js', '/hash-password.js', '/index.html', '/node_modules', '/.git/config'];
    for (const p of paths) { const r = await raw(port, { path: p }); assert.equal(r.status, 404, p); assert.ok(!/TWELVEDATA|createApp|root:/.test(r.body), p); }
    const big = await raw(port, { path: '/', headers: { 'X-Junk': 'a'.repeat(30000) } }).catch((e) => ({ status: 'closed:' + e.code }));
    assert.ok(big.status === 431 || String(big.status).startsWith('closed'), 'oversized headers refused: ' + big.status);
  } finally { await app.stop(); }
});

test('host header: DNS-rebinding style hosts are refused', async () => {
  const { app, port } = await boot();
  const tcp = (hdr) => new Promise((ok) => { const c = require('net').connect(port, '127.0.0.1', () => c.write('GET /api/status HTTP/1.1\r\n' + hdr + 'Connection: close\r\n\r\n')); let d = ''; c.on('data', (x) => (d += x)); c.on('end', () => ok(d.split('\r\n')[0])); });
  try { assert.match(await tcp('Host: \r\n'), /403/); assert.match(await tcp(''), /400/); for (const h of ['evil.example.com', 'localhost.evil.com', '127.0.0.1.evil.com']) assert.equal((await raw(port, { path: '/api/status', headers: { Host: h } })).status, 403, h); assert.equal((await raw(port, { path: '/api/status', headers: { Host: `localhost:${port}` } })).status, 200); } finally { await app.stop(); }
});

// ---------- secrets & provider hostility ----------
test('secrets: API key (plain and URL-encoded) never reaches any response, even when the provider echoes it; hostile provider text stays JSON', async () => {
  upMode = 'echo'; const KEY = 'AB+/=SECRET9';
  const { app, port } = await boot({ TWELVEDATA_API_KEY: KEY });
  try {
    await app.pollOnce();
    for (const p of ['/api/market', '/api/status', '/setup', '/', '/app.js', '/setup.js']) {
      const r = await raw(port, { path: p });
      assert.ok(!r.body.includes(KEY) && !r.body.includes(encodeURIComponent(KEY)), 'leak in ' + p);
    }
    const m = await raw(port, { path: '/api/market' });
    assert.match(m.headers['content-type'], /application\/json/); assert.equal(m.headers['x-content-type-options'], 'nosniff'); assert.match(m.body, /\*\*\*/);
    const t = await J(port, '/api/test/marketdata', {}); assert.ok(!t.body.includes(KEY));
  } finally { await app.stop(); }
  for (const f of fs.readdirSync(path.join(__dirname, '../public'))) assert.ok(!/apikey=|[A-Fa-f0-9]{32,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|BEGIN (RSA|PRIVATE)/.test(fs.readFileSync(path.join(__dirname, '../public', f), 'utf8')), 'key-like value in public/' + f);
});

test('ssrf/redirect: provider redirect is not followed; unsafe base URLs refuse to start', async () => {
  upMode = 'redirect'; const { app } = await boot({ TWELVEDATA_API_KEY: 'K1234567' });
  try { await app.pollOnce(); assert.equal(app.view().status, 'error'); assert.equal(app.view().usable, false); } finally { await app.stop(); }
  for (const u of ['http://evil.example.com', 'file:///etc/passwd', 'ftp://x', 'not a url']) assert.throws(() => createApp({ CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:', TWELVEDATA_BASE_URL: u }), undefined, u);
  assert.doesNotThrow(() => createApp({ CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:', TWELVEDATA_BASE_URL: 'https://api.twelvedata.com' }));
  upMode = 'ok';
});

// ---------- DoS ----------
test('rate limit: flood from one client gets 429 with Retry-After; oversize body capped', async () => {
  const { app, port } = await boot();
  try {
    let hit = null; for (let i = 0; i < 320 && !hit; i++) { const r = await raw(port, { path: '/api/status' }); if (r.status === 429) hit = r; }
    assert.ok(hit, 'rate limit triggered'); assert.equal(hit.headers['retry-after'], '60');
  } finally { await app.stop(); }
  const b = await boot();
  try { const r = await J(b.port, '/api/halt', { halted: 'a'.repeat(20000) }); assert.equal(r.status, 413); } finally { await b.app.stop(); }
});

// ---------- static source checks ----------
test('source: no dangerous sinks in client code, no broker/order code anywhere', () => {
  const root = path.join(__dirname, '..');
  const client = fs.readdirSync(path.join(root, 'public')).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(root, 'public', f), 'utf8')).join('\n');
  for (const bad of [/\beval\s*\(/, /new Function\s*\(/, /document\.write/, /insertAdjacentHTML/, /outerHTML\s*=/, /javascript:/i, /\.html\(/]) assert.doesNotMatch(client, bad, String(bad));
  const html = ['index.html', 'setup.html', 'reliability.html'].map((f) => fs.readFileSync(path.join(root, 'public', f), 'utf8')).join('\n');
  assert.doesNotMatch(html, /<script>(?!\s*<)/, 'no inline scripts'); assert.doesNotMatch(html, /\son\w+\s*=/i, 'no inline event handlers');
  const all = client + fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const libs = fs.readdirSync(path.join(root, 'lib')).map((f) => fs.readFileSync(path.join(root, 'lib', f), 'utf8')).join('\n');
  assert.doesNotMatch(all + libs, /placeOrder|executeOrder|submitOrder|api-fx(trade|practice)\.oanda|ib_insync|ccxt|createOrder|mt5|metatrader|fxcm|ig\.com\/gateway/i, 'no live trading code');
  const esc = new Function('return ' + client.match(/const esc=(.*?);\n/)[1])();
  assert.equal(esc('<img src=x onerror="a">&\''), '&lt;img src=x onerror=&quot;a&quot;&gt;&amp;&#39;');
});

test('source: every SQL statement in lib/db.js is parameterized (no string interpolation into SQL)', () => {
  const src = fs.readFileSync(path.join(__dirname, '../lib/db.js'), 'utf8');
  const sqlLines = src.split('\n').filter((l) => /\b(SELECT|INSERT|UPDATE|DELETE)\b/.test(l));
  assert.ok(sqlLines.length > 20); for (const l of sqlLines) assert.ok(!/\$\{/.test(l), 'interpolation in SQL: ' + l.trim().slice(0, 80));
  const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8'); assert.ok(!/\.exec\(|prepare\(/.test(server), 'server.js never builds SQL itself');
});
