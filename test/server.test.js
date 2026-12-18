'use strict';
// TEST FIXTURES ONLY. The mock upstream below exists to exercise the server's parsing,
// freshness and error handling. Nothing here is ever served by the real app.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { createApp } = require('../server.js');

let mode = 'fresh';
let mock, mockPort;
const fmt = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
function candles(endMs, n = 20, bad) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = endMs - i * 300000; const base = 1.1 + (i % 5) * 0.0001;
    out.push({ datetime: fmt(t), open: String(base), high: String(base + 0.0003), low: String(base - 0.0003), close: String(bad && i === 0 ? 'abc' : base + 0.0001) });
  }
  return out; // newest first, like the real provider
}
before(async () => {
  mock = http.createServer((req, res) => {
    const now = Date.now(); const cur = now - (now % 300000);
    const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (mode === 'fresh') return json(200, { status: 'ok', values: candles(cur) });
    if (mode === 'stale') return json(200, { status: 'ok', values: candles(cur - 7200000) });
    if (mode === 'apierr') return json(200, { code: 401, message: '**apikey** parameter is incorrect', status: 'error' });
    if (mode === 'http500') return json(500, { oops: true });
    if (mode === 'garbage') { res.writeHead(200); return res.end('<html>nope</html>'); }
    if (mode === 'badvalue') return json(200, { status: 'ok', values: candles(cur, 5, true) });
    if (mode === 'empty') return json(200, { status: 'ok', values: [] });
    if (mode === 'hang') return; // never answers
  });
  await new Promise((ok) => mock.listen(0, '127.0.0.1', ok));
  mockPort = mock.address().port;
});
after(() => { mock.closeAllConnections?.(); mock.close(); });

const mk = (extra = {}) => createApp({ CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:', TWELVEDATA_API_KEY: 'SECRETKEY123', TWELVEDATA_BASE_URL: `http://127.0.0.1:${mockPort}`, REQUEST_TIMEOUT_MS: '400', ...extra });
const get = (app, p) => fetch(`http://127.0.0.1:${app.server.address().port}${p}`);
const run = async (app, fn) => { await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok)); try { await fn(); } finally { await app.stop(); } };

test('no key -> not_configured, unusable, 503, setup hint', async () => {
  const app = createApp({ CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:',});
  await run(app, async () => {
    await app.pollOnce();
    const r = await get(app, '/api/market'); const j = await r.json();
    assert.equal(r.status, 503); assert.equal(j.status, 'not_configured'); assert.equal(j.usable, false);
    assert.match(j.error, /TWELVEDATA_API_KEY/); assert.equal(j.price, null);
  });
});

test('fresh data -> connected, price = last close, candles ascending, key never leaked', async () => {
  mode = 'fresh'; const app = mk();
  await run(app, async () => {
    await app.pollOnce();
    const r = await get(app, '/api/market'); const j = await r.json();
    assert.equal(r.status, 200); assert.equal(j.status, 'connected'); assert.equal(j.usable, true);
    assert.equal(j.price, j.candles[j.candles.length - 1].c);
    for (let i = 1; i < j.candles.length; i++) assert.ok(Date.parse(j.candles[i].t) > Date.parse(j.candles[i - 1].t));
    const s = JSON.stringify(await (await get(app, '/api/status')).json()) + JSON.stringify(j);
    assert.ok(!s.includes('SECRETKEY123'));
  });
});

test('stale data -> stale, unusable', async () => {
  mode = 'stale'; const app = mk();
  await run(app, async () => { await app.pollOnce(); const j = app.view(); assert.equal(j.status, 'stale'); assert.equal(j.usable, false); });
});

for (const [m, re] of [['apierr', /401/], ['http500', /500/], ['garbage', /לא תקינה/], ['badvalue', /לא תקין/], ['empty', /לא כוללת נרות/]]) {
  test(`provider failure "${m}" -> error with clear message`, async () => {
    mode = m; const app = mk();
    await run(app, async () => { await app.pollOnce(); const j = app.view(); assert.equal(j.status, 'error'); assert.equal(j.usable, false); assert.match(j.error, re); assert.equal(j.price, null); });
  });
}

test('timeout -> error', async () => {
  mode = 'hang'; const app = mk();
  await run(app, async () => { await app.pollOnce(); const j = app.view(); assert.equal(j.status, 'error'); assert.match(j.error, /זמן ההמתנה/); });
});

async function closedPort() { const s = require('net').createServer(); await new Promise((ok) => s.listen(0, '127.0.0.1', ok)); const p = s.address().port; await new Promise((ok) => s.close(ok)); return p; }
test('unreachable provider -> error', async () => {
  const app = createApp({ CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:', TWELVEDATA_API_KEY: 'SECRETKEY123', TWELVEDATA_BASE_URL: `http://127.0.0.1:${await closedPort()}`, REQUEST_TIMEOUT_MS: '400' });
  await run(app, async () => { await app.pollOnce(); const j = app.view(); assert.equal(j.status, 'error'); assert.equal(j.usable, false); assert.match(j.error, /ECONNREFUSED/, 'real cause is shown, not just "fetch failed"'); assert.ok(!/fetch failed/.test(j.error)); });
});

test('error then recovery -> usable again, old data not served during error', async () => {
  mode = 'fresh'; const app = mk();
  await run(app, async () => {
    await app.pollOnce(); assert.equal(app.view().usable, true);
    mode = 'http500'; await app.pollOnce(); assert.equal(app.view().usable, false);
    const r = await get(app, '/api/market'); assert.equal(r.status, 503);
    mode = 'fresh'; await app.pollOnce(); assert.equal(app.view().usable, true);
  });
});

test('routing and host protection', async () => {
  const app = createApp({ CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:',});
  await run(app, async () => {
    assert.equal((await get(app, '/nope')).status, 404);
    assert.equal((await get(app, '/../server.js')).status, 404);
    assert.equal((await get(app, '/setup')).status, 200);
    // fetch() ignores a custom Host header, so use raw http here
    const code = await new Promise((ok) => http.request({ host: '127.0.0.1', port: app.server.address().port, path: '/api/status', headers: { Host: 'evil.example.com' } }, (r) => { r.resume(); ok(r.statusCode); }).end());
    assert.equal(code, 403);
  });
});

test('test endpoint: refuses without key, rate limits repeated calls', async () => {
  mode = 'fresh'; const noKey = createApp({ CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:',});
  await run(noKey, async () => { const r = await fetch(`http://127.0.0.1:${noKey.server.address().port}/api/test/marketdata`, { method: 'POST', headers: { 'X-Requested-With': 'eurusd-ui' } }); assert.equal(r.status, 400); });
  const app = mk();
  await run(app, async () => {
    const u = `http://127.0.0.1:${app.server.address().port}/api/test/marketdata`;
    const a = await fetch(u, { method: 'POST', headers: { 'X-Requested-With': 'eurusd-ui' } }); assert.equal(a.status, 200); assert.equal((await a.json()).ok, true);
    assert.equal((await fetch(u, { method: 'POST', headers: { 'X-Requested-With': 'eurusd-ui' } })).status, 429);
  });
});
