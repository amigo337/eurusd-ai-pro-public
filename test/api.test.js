'use strict';
// End-to-end API tests. Provider and Telegram are LOCAL MOCKS and candles are SYNTHETIC (fixtures only).
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { createApp, hashPassword } = require('../server.js');
const { decide, DEFAULTS } = require('../lib/analysis');

const rng = (seed) => { let s = seed >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32; };
// index 1500 = Tuesday 00:00 UTC (a weekend would be vetoed by design)
function series(n, seed, drift) { const r = rng(seed), t0 = Date.UTC(2026, 0, 13, 0, 0) - 1500 * 300000; let p = 1.1; const out = []; for (let i = 0; i < n; i++) { const o = p, c = o + drift + 0.00012 * Math.sin(i / 9) + (r() - 0.5) * 0.0008, h = Math.max(o, c) + r() * 0.00024, l = Math.min(o, c) - r() * 0.00024; out.push({ t: new Date(t0 + i * 300000).toISOString(), o, h, l, c }); p = c; } return out; }
const X = (c) => ({ c, now: Date.parse(c[c.length - 1].t) + 360000, settings: DEFAULTS, events: [], calendarFresh: false, skipFresh: true, account: { halted: false, openPos: false, dailyLossPct: 0 } });
let S, E; // synthetic series and the index of the "forming" candle
before(() => { for (let seed = 1; seed < 80 && !S; seed++) { const s = series(1800, seed, seed % 2 ? 0.000004 : -0.000004); for (let e = 1500; e < 1790; e++) if (decide(X(s.slice(e - 99, e))).action !== 'WAIT') { S = s; E = e; break; } } assert.ok(S, 'fixture with a proposal exists'); });

let fakeNow, e, upMode = 'ok', upKeyless = false;
const fmt = (t) => t.slice(0, 19).replace('T', ' ');
const up = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), n = Number(u.searchParams.get('outputsize')) || 100; res.writeHead(200, { 'Content-Type': 'application/json' });
  if (upMode === 'err') return res.end(JSON.stringify({ status: 'error', code: 429, message: 'limit' }));
  const w = S.slice(Math.max(0, e + 1 - n), e + 1).map((c, i, a) => (i === a.length - 1 ? { ...c, o: a[i - 1].c, h: a[i - 1].c, l: a[i - 1].c, c: a[i - 1].c } : c));
  res.end(JSON.stringify({ status: 'ok', values: w.reverse().map((c) => ({ datetime: fmt(c.t), open: String(c.o), high: String(c.h), low: String(c.l), close: String(c.c) })) }));
});
let upPort; before(async () => { await new Promise((ok) => up.listen(0, '127.0.0.1', ok)); upPort = up.address().port; }); after(() => { up.closeAllConnections?.(); up.close(); });

const H = { 'X-Requested-With': 'eurusd-ui', 'Content-Type': 'application/json' };
const raw = (port, { method = 'GET', path: p = '/', headers = {}, body } = {}) => new Promise((ok, bad) => { const r = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => { let j = null; try { j = JSON.parse(d); } catch (_) { /* not json */ } ok({ status: res.statusCode, headers: res.headers, body: d, json: j }); }); }); r.on('error', bad); if (body) r.write(body); r.end(); });
const get = (port, p, h = {}) => raw(port, { path: p, headers: h });
const post = (port, p, b, h = {}) => raw(port, { method: 'POST', path: p, headers: { ...H, ...h }, body: typeof b === 'string' ? b : JSON.stringify(b || {}) });
async function boot(env = {}, dbFile = ':memory:') {
  e = E; fakeNow = Date.parse(S[E].t) + 60000; upMode = 'ok';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-'));
  const app = createApp({ CROSSCHECK_ENABLED: '0', DB_PATH: dbFile, AUDIT_LOG_DIR: dir, TWELVEDATA_API_KEY: 'KEY123456', TWELVEDATA_BASE_URL: `http://127.0.0.1:${upPort}`, REQUEST_TIMEOUT_MS: '3000', ...env }, { clock: () => fakeNow });
  await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok)); return { app, dir, port: app.server.address().port };
}

test('flow: decision with six reports -> approve -> open trade -> duplicate blocked -> manual close -> stats, audit log', async () => {
  const { app, port, dir } = await boot();
  try {
    await app.pollOnce(); const d = (await get(port, '/api/decision')).json.decision;
    assert.equal(d.status, 'pending'); assert.equal(d.reports.length, 6); assert.ok(['BUY', 'SELL'].includes(d.action)); assert.equal(d.reports[3].status, 'unavailable'); assert.ok(d.confidence <= 0.6);
    assert.ok(d.proposal.sl && d.proposal.tp && d.risk.approved === true); assert.ok(d.confidenceNote.includes('אינו הסתברות'));
    const notes = (await get(port, '/api/notifications')).json.notifications.map((n) => n.type); assert.ok(notes.includes('analysis_complete') && notes.includes('opportunity'));
    assert.equal((await post(port, '/api/decision/approve', { id: "d1'; DROP TABLE decisions;--" })).status, 400); assert.equal((await post(port, '/api/decision/approve', { id: 'd123456789' })).status, 409);
    assert.equal((await post(port, '/api/decision/approve', { id: d.id })).status, 200);
    const sim = (await get(port, '/api/sim')).json; assert.equal(sim.account.openPos, true); assert.equal(sim.open.side, d.action);
    assert.equal((await post(port, '/api/decision/approve', { id: d.id })).status, 409); assert.equal((await post(port, '/api/decision/reject', { id: d.id })).status, 409);
    assert.equal((await post(port, '/api/sim/close', {})).status, 200); assert.equal((await post(port, '/api/sim/close', {})).status, 409);
    const s2 = (await get(port, '/api/sim')).json; assert.equal(s2.stats.trades, 1); assert.ok(s2.account.balance < 10000, 'spread+slippage cost makes an instant round trip a small loss'); assert.equal(s2.open, null);
    const log = fs.readFileSync(path.join(dir, 'audit.log'), 'utf8'); assert.match(log, /sim_approve/); assert.match(log, /sim_close_manual/);
    assert.equal((await post(port, '/api/sim/reset', {})).status, 400); assert.equal((await post(port, '/api/sim/reset', { confirm: true })).status, 200); assert.equal((await get(port, '/api/sim')).json.stats.trades, 0);
  } finally { await app.stop(); }
});

test('reject flow and decision supersede', async () => {
  const { app, port } = await boot();
  try {
    await app.pollOnce(); const d = (await get(port, '/api/decision')).json.decision; assert.equal((await post(port, '/api/decision/reject', { id: d.id })).status, 200);
    assert.equal((await get(port, '/api/decision')).json.decision.status, 'rejected'); assert.equal((await post(port, '/api/decision/approve', { id: d.id })).status, 409);
    await app.pollOnce(); assert.equal((await get(port, '/api/decisions')).json.decisions.length, 1, 'same candle: still one decision');
  } finally { await app.stop(); }
});

test('settings: validated, persisted; bad input rejected', async () => {
  const { app, port } = await boot();
  try {
    assert.equal((await post(port, '/api/settings', { riskPct: 0.5, spreadPips: 1.2 })).status, 200); const s = (await get(port, '/api/settings')).json.settings; assert.equal(s.riskPct, 0.5); assert.equal(s.spreadPips, 1.2);
    for (const bad of [{ riskPct: 99 }, { riskPct: '1' }, { evil: 1 }, { minStopPips: 30, maxStopPips: 20 }, { minRR: null }, []]) assert.equal((await post(port, '/api/settings', bad)).status, 400, JSON.stringify(bad));
    assert.equal((await post(port, '/api/settings', '{bad')).status, 400);
  } finally { await app.stop(); }
});

test('halt: blocks approval and survives restart; resume works', async () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'db-')), 't.db'); let b = await boot({}, f);
  try {
    await b.app.pollOnce(); const d = (await get(b.port, '/api/decision')).json.decision;
    assert.equal((await post(b.port, '/api/halt', { halted: true })).status, 200); const r = await post(b.port, '/api/decision/approve', { id: d.id }); assert.equal(r.status, 409); assert.match(r.json.error, /חירום/);
    assert.ok((await get(b.port, '/api/notifications')).json.notifications.some((n) => n.type === 'halt'));
  } finally { await b.app.stop(); }
  b = await boot({}, f);
  try {
    await b.app.pollOnce(); assert.equal(b.app.view().halted, true, 'halt persisted across restart'); await post(b.port, '/api/halt', { halted: false });
    const d = (await get(b.port, '/api/decision')).json.decision; assert.equal((await post(b.port, '/api/decision/approve', { id: d.id })).status, 200, 'approval works after resume');
  } finally { await b.app.stop(); }
});

test('news calendar: validation, SQL-injection text stored literally, delete, and it makes the news agent available', async () => {
  const { app, port } = await boot();
  try {
    await app.pollOnce(); const ev = (o) => post(port, '/api/events', o), ts = new Date(fakeNow + 3 * 3600e3).toISOString();
    for (const bad of [{ ts: 'x', title: 'a', impact: 'high' }, { ts, title: '', impact: 'high' }, { ts, title: 'x'.repeat(101), impact: 'high' }, { ts, title: 'a', impact: 'huge' }, { ts: new Date(fakeNow + 900 * 864e5).toISOString(), title: 'a', impact: 'low' }]) assert.equal((await ev(bad)).status, 400, JSON.stringify(bad).slice(0, 50));
    const inj = "'); DROP TABLE events;-- <img src=x onerror=alert(1)>"; const r = await ev({ ts, title: inj, impact: 'high' }); assert.equal(r.status, 200);
    const list = (await get(port, '/api/events')).json; assert.equal(list.events[0].title, inj); assert.ok(list.lastEntry);
    e = E + 1; fakeNow += 300000; await app.pollOnce(); const d = (await get(port, '/api/decision')).json.decision; assert.equal(d.reports[3].status, 'ok', 'calendar now fresh');
    assert.equal((await post(port, '/api/events/delete', { id: r.json.id })).status, 200); assert.equal((await get(port, '/api/events')).json.events.length, 0); assert.equal((await post(port, '/api/events/delete', { id: 'x' })).status, 400);
  } finally { await app.stop(); }
});

test('backtest API: runs on provider history, stores result, validates, rate-limits, needs key', async () => {
  const { app, port } = await boot();
  try {
    for (const bad of [{ candles: 10 }, { candles: 99999 }, { candles: 1500.5 }, { candles: '1500' }, {}]) assert.equal((await post(port, '/api/backtest', bad)).status, 400);
    const t0 = Date.now(), r = await post(port, '/api/backtest', { candles: 1500 }); assert.equal(r.status, 200, r.body.slice(0, 200)); const ms = Date.now() - t0;
    assert.ok(r.json.period.candles >= 1400 && r.json.stats.trades >= 0 && r.json.caveats.length >= 4); assert.equal(r.json.source, 'Twelve Data'); console.log(`    backtest 1500 candles: ${ms}ms, trades=${r.json.stats.trades}`);
    assert.equal((await post(port, '/api/backtest', { candles: 1500 })).status, 429); assert.equal((await get(port, '/api/backtest')).json.backtests.length, 1);
  } finally { await app.stop(); }
  const nk = await boot({ TWELVEDATA_API_KEY: '' }); try { assert.equal((await post(nk.port, '/api/backtest', { candles: 1500 })).status, 400); } finally { await nk.app.stop(); }
  const er = await boot(); try { upMode = 'err'; const r = await post(er.port, '/api/backtest', { candles: 1500 }); assert.equal(r.status, 502); assert.match(r.json.error, /429/); assert.ok(!r.body.includes('KEY123456')); } finally { await er.app.stop(); }
});

test('telegram: test endpoint, only configured event types are sent, failures surfaced, token never leaks', async () => {
  let tgMode = 'ok', sent = []; const tgs = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { sent.push(JSON.parse(b).text); res.writeHead(tgMode === 'ok' ? 200 : 403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(tgMode === 'ok' ? { ok: true } : { ok: false, description: 'Forbidden ' + req.url })); }); });
  await new Promise((ok) => tgs.listen(0, '127.0.0.1', ok)); const tenv = { TELEGRAM_BASE_URL: `http://127.0.0.1:${tgs.address().port}`, TELEGRAM_BOT_TOKEN: '999:TOKENSECRET', TELEGRAM_CHAT_ID: '7' };
  const wait = async (fn) => { for (let i = 0; i < 40; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 25)); } };
  try {
    const { app, port } = await boot(tenv);
    try {
      assert.equal((await post(port, '/api/test/telegram', {})).json.ok, true); assert.equal((await post(port, '/api/test/telegram', {})).status, 429);
      await app.pollOnce(); await wait(() => sent.length >= 2); const ns = (await get(port, '/api/notifications')).json.notifications;
      assert.equal(ns.find((n) => n.type === 'opportunity').telegram, 'sent'); assert.equal(ns.find((n) => n.type === 'analysis_complete').telegram, 'skipped'); assert.ok(sent.some((t) => t.includes('הזדמנות')));
      assert.equal((await get(port, '/api/status')).json.telegram.configured, true);
    } finally { await app.stop(); }
    tgMode = 'err'; sent = []; const b = await boot(tenv);
    try {
      const r = await post(b.port, '/api/test/telegram', {}); assert.equal(r.json.ok, false); assert.ok(!r.body.includes('TOKENSECRET')); await b.app.pollOnce(); await wait(() => (b.app.db.notifications(10).find((n) => n.type === 'opportunity') || {}).telegram?.startsWith('failed'));
      const all = JSON.stringify((await get(b.port, '/api/notifications')).json) + JSON.stringify((await get(b.port, '/api/status')).json); assert.match(all, /failed/); assert.ok(!all.includes('TOKENSECRET'));
    } finally { await b.app.stop(); }
    const n = await boot({}); try { assert.equal((await post(n.port, '/api/test/telegram', {})).status, 400); assert.equal((await get(n.port, '/api/status')).json.telegram.configured, false); } finally { await n.app.stop(); }
  } finally { tgs.closeAllConnections?.(); tgs.close(); }
});

test('webhook: disabled by default; with secret every invalid case is rejected; valid never executes; no cookie needed', async () => {
  const off = await boot(); try { assert.equal((await post(off.port, '/webhooks/tradingview', {})).status, 404); } finally { await off.app.stop(); }
  assert.throws(() => createApp({ CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:', TRADINGVIEW_WEBHOOK_SECRET: 'short' }), /קצר/);
  const SEC = 'x'.repeat(10) + 'SeCrEt-Webhook-123456789'; const { app, port } = await boot({ TRADINGVIEW_WEBHOOK_SECRET: SEC, APP_PASSWORD_HASH: hashPassword('a long test password') });
  const body = (o) => JSON.stringify({ secret: SEC, symbol: 'EURUSD', tf: '5', side: 'BUY', price: 1.1, sl: 1.099, tp: 1.102, time: new Date().toISOString(), ...o });
  const wh = (b, h = { 'Content-Type': 'application/json' }) => raw(port, { method: 'POST', path: '/webhooks/tradingview', headers: h, body: b });
  try {
    assert.equal((await get(port, '/api/status')).status, 401, 'rest of app still needs login');
    assert.equal((await wh(body({ secret: 'wrong' }))).status, 401); assert.equal(app.db.webhooks().length, 0, 'unauthenticated junk is not stored');
    for (const [o, why] of [[{ symbol: 'GBPUSD' }, 'symbol'], [{ tf: '15' }, 'tf'], [{ side: 'HOLD' }, 'side'], [{ price: 'x' }, 'num'], [{ sl: 1.105 }, 'levels'], [{ price: 5 }, 'range'], [{ time: new Date(Date.now() - 600000).toISOString() }, 'stale'], [{ time: undefined }, 'notime']]) assert.equal((await wh(body(o))).status, 422, why);
    const ok = await wh(body({}), { 'Content-Type': 'text/plain' }); assert.equal(ok.status, 200); assert.equal(ok.json.executed, false);
    const t = new Date().toISOString(); assert.equal((await wh(body({ time: t, price: 1.1005, sl: 1.0995, tp: 1.1025 }))).status, 200); assert.equal((await wh(body({ time: t, price: 1.1005, sl: 1.0995, tp: 1.1025 }))).status, 409, 'replay refused');
    assert.equal((await wh('{bad')).status, 400); assert.equal((await wh('x'.repeat(5000))).status, 413);
    assert.equal(app.db.openTrade(), null, 'webhook never opens a trade'); assert.ok(app.db.notifications(20).some((n) => n.type === 'external_alert'));
    assert.ok(app.db.webhooks(30).every((w) => !w.payload.includes(SEC)), 'secret never stored'); assert.equal(app.db.webhooks(30).filter((w) => w.status === 'accepted').length, 2);
  } finally { await app.stop(); }
});

test('status/market shape and database health', async () => {
  const { app, port } = await boot();
  try { await app.pollOnce(); const s = (await get(port, '/api/status')).json; assert.equal(s.database.ok, true); assert.equal(s.webhook.enabled, false); assert.equal(s.telegram.implemented, true); const m = (await get(port, '/api/market')).json; assert.equal(m.usable, true); assert.equal(m.halted, false); } finally { await app.stop(); }
});
