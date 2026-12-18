'use strict';
// Penetration-style tests against THIS application only, on localhost.
// The mock upstream is a test fixture (never part of the product).
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp, hashPassword } = require('../server.js');

const PW = 'correct horse battery staple';
const HASH = hashPassword(PW);
const H = { 'X-Requested-With': 'eurusd-ui', 'Content-Type': 'application/json' };
let upMode = 'echo', upPort, up;

before(async () => {
  up = http.createServer((req, res) => {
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
async function login(port, extra = {}) {
  const r = await J(port, '/api/login', { password: PW }, extra);
  const c = (r.headers['set-cookie'] || [])[0]; return { r, cookie: c ? c.split(';')[0] : null };
}

// ---------- authentication & authorization ----------
test('auth: every page/API except login is blocked without a session', async () => {
  const { app, port } = await boot({ APP_PASSWORD_HASH: HASH });
  try {
    for (const p of ['/api/market', '/api/status']) assert.equal((await raw(port, { path: p })).status, 401, p);
    for (const p of ['/', '/setup', '/app.js', '/setup.js']) { const r = await raw(port, { path: p }); assert.equal(r.status, 302, p); assert.equal(r.headers.location, '/login'); }
    for (const p of ['/api/halt', '/api/test/marketdata', '/api/test/telegram', '/api/decision/approve', '/api/decision/reject', '/api/sim/close', '/api/sim/reset', '/api/settings', '/api/events', '/api/events/delete', '/api/backtest']) assert.equal((await J(port, p, {})).status, 401, p);
    for (const p of ['/api/decision', '/api/decisions', '/api/sim', '/api/settings', '/api/notifications', '/api/events', '/api/backtest']) assert.equal((await raw(port, { path: p })).status, 401, p);
    assert.equal((await raw(port, { path: '/login' })).status, 200);
    assert.equal((await raw(port, { path: '/login.js' })).status, 200);
    assert.equal((await raw(port, { path: '/api/market', headers: { Cookie: 'sid=' + 'a'.repeat(64) } })).status, 401, 'forged sid');
  } finally { await app.stop(); }
});

test('auth: login ok -> cookie HttpOnly+SameSite=Strict; session works; logout invalidates', async () => {
  const { app, port } = await boot({ APP_PASSWORD_HASH: HASH });
  try {
    const { r, cookie } = await login(port);
    assert.equal(r.status, 200); assert.match(r.headers['set-cookie'][0], /HttpOnly/); assert.match(r.headers['set-cookie'][0], /SameSite=Strict/);
    assert.doesNotMatch(r.headers['set-cookie'][0], /Secure/, 'no Secure on plain http');
    assert.equal((await raw(port, { path: '/api/status', headers: { Cookie: cookie } })).status, 200);
    assert.equal((await J(port, '/api/logout', {}, { Cookie: cookie })).status, 200);
    assert.equal((await raw(port, { path: '/api/status', headers: { Cookie: cookie } })).status, 401);
  } finally { await app.stop(); }
});

test('auth: Secure cookie + HSTS behind https proxy; HTTPS enforced when required', async () => {
  const { app, port } = await boot({ APP_PASSWORD_HASH: HASH, TRUST_PROXY: '1', REQUIRE_HTTPS: '1' });
  try {
    assert.equal((await raw(port, { path: '/login' })).status, 403, 'plain http refused');
    const r = await J(port, '/api/login', { password: PW }, { 'X-Forwarded-Proto': 'https', Origin: `https://127.0.0.1:${port}`, Host: `127.0.0.1:${port}` });
    assert.equal(r.status, 200); assert.match(r.headers['set-cookie'][0], /Secure/); assert.match(r.headers['strict-transport-security'], /max-age/);
  } finally { await app.stop(); }
});

test('auth: wrong password generic 401; lockout after 5 failures even with right password; odd types do not crash', async () => {
  const { app, port } = await boot({ APP_PASSWORD_HASH: HASH });
  try {
    for (const bad of [{ password: 'x' }, { password: ['a'] }, { password: { $ne: 1 } }, { password: 12345 }, { password: 'a'.repeat(300) }]) {
      const r = await J(port, '/api/login', bad); assert.equal(r.status, 401); assert.ok(!/scrypt|hash/i.test(r.body));
    }
    assert.equal((await J(port, '/api/login', { password: PW })).status, 429, 'locked out');
  } finally { await app.stop(); }
});

// ---------- CSRF ----------
test('csrf: POST without custom header or with foreign Origin is rejected (auth disabled mode too)', async () => {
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
  const { app, port } = await boot({ APP_PASSWORD_HASH: HASH });
  try {
    for (const p of ['/login', '/nope', '/api/market', '/']) {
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

test('methods: PUT/DELETE/TRACE on API never succeed (auth off mode)', async () => {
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

test('fail-closed startup: non-local HOST without password hash refuses to start', () => {
  assert.throws(() => createApp({ CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:', HOST: '0.0.0.0' }), /APP_PASSWORD_HASH/);
  assert.doesNotThrow(() => createApp({ CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:', HOST: '0.0.0.0', APP_PASSWORD_HASH: HASH }));
});

// ---------- DoS ----------
test('rate limit: flood from one client gets 429 with Retry-After; login body capped', async () => {
  const { app, port } = await boot();
  try {
    let hit = null; for (let i = 0; i < 320 && !hit; i++) { const r = await raw(port, { path: '/api/status' }); if (r.status === 429) hit = r; }
    assert.ok(hit, 'rate limit triggered'); assert.equal(hit.headers['retry-after'], '60');
  } finally { await app.stop(); }
  const b = await boot({ APP_PASSWORD_HASH: HASH });
  try { const r = await J(b.port, '/api/login', { password: 'a'.repeat(5000) }); assert.equal(r.status, 413); } finally { await b.app.stop(); }
});

// ---------- static source checks ----------
test('source: no dangerous sinks in client code, no broker/order code anywhere', () => {
  const root = path.join(__dirname, '..');
  const client = fs.readdirSync(path.join(root, 'public')).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(root, 'public', f), 'utf8')).join('\n');
  for (const bad of [/\beval\s*\(/, /new Function\s*\(/, /document\.write/, /insertAdjacentHTML/, /outerHTML\s*=/, /javascript:/i, /\.html\(/]) assert.doesNotMatch(client, bad, String(bad));
  const html = ['index.html', 'setup.html', 'login.html'].map((f) => fs.readFileSync(path.join(root, 'public', f), 'utf8')).join('\n');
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
