'use strict';
// Multi-timeframe, indicators, health. Provider is a LOCAL MOCK recording the requested interval; candles are SYNTHETIC.
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http'), fs = require('fs');
const { createApp } = require('../server.js');
const ind = require('../lib/indicators');
const bt = require('../lib/backtest');
const { TF } = require('../lib/timeframes');

const fmtDate = (ms, daily) => { const s = new Date(ms).toISOString(); return daily ? s.slice(0, 10) : s.slice(0, 19).replace('T', ' '); };
function mock() {
  const calls = []; let mode = 'ok';
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), iv = u.searchParams.get('interval'), n = Number(u.searchParams.get('outputsize')); calls.push({ iv, n });
    res.writeHead(200, { 'Content-Type': 'application/json' }); if (mode === 'err') return res.end(JSON.stringify({ status: 'error', code: 429, message: 'limit' }));
    const tf = Object.values(TF).find((t) => t.iv === iv); if (!tf) return res.end(JSON.stringify({ status: 'error', code: 400, message: 'bad interval' }));
    const now = Date.now(), cur = now - (now % tf.ms), vals = []; let p = 1.1;
    for (let i = n; i >= 0; i--) { const t = cur - i * tf.ms, o = p, c = o + 0.0001 * Math.sin(i / 7) + 0.00003, h = Math.max(o, c) + 0.00005, l = Math.min(o, c) - 0.00005; vals.push({ datetime: fmtDate(t, iv === '1day'), open: String(o), high: String(h), low: String(l), close: String(c) }); p = c; }
    res.end(JSON.stringify({ status: 'ok', values: vals.reverse() }));
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ srv, calls, port: srv.address().port, set: (m) => (mode = m) })));
}
const raw = (port, p, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, bad) => { const r = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => { let j = null; try { j = JSON.parse(d); } catch (_) { /* */ } ok({ status: res.statusCode, json: j, body: d }); }); }); r.on('error', bad); if (body) r.write(body); r.end(); });
async function boot(m, env = {}) { const app = createApp({ CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:', AUDIT_LOG_DIR: fs.mkdtempSync('/tmp/mtf-'), TWELVEDATA_API_KEY: 'KEY123456', TWELVEDATA_BASE_URL: `http://127.0.0.1:${m.port}`, ...env }); await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok)); return { app, port: app.server.address().port }; }

test('all 7 timeframes: correct provider interval, closed candles only, indicators present, daily dates parse', async () => {
  const m = await mock(), { app, port } = await boot(m);
  try {
    for (const [tf, def] of Object.entries(TF)) {
      const r = await raw(port, `/api/candles?tf=${tf}&n=120`); assert.equal(r.status, 200, tf + ' ' + r.body.slice(0, 120));
      assert.equal(m.calls[m.calls.length - 1].iv, def.iv); const c = r.json.candles; assert.ok(c.length >= 100, tf);
      assert.ok(c.every((k) => Date.parse(k.t) + def.ms <= Date.now()), tf + ': forming candle excluded');
      for (let i = 1; i < c.length; i++) assert.ok(Date.parse(c[i].t) > Date.parse(c[i - 1].t));
      assert.ok(r.json.indicators && Number.isFinite(r.json.indicators.rsi) && Number.isFinite(r.json.indicators.macd) && ['BULLISH', 'BEARISH', 'NEUTRAL'].includes(r.json.indicators.sentimentLabel), tf);
    }
  } finally { await app.stop(); m.srv.closeAllConnections?.(); m.srv.close(); }
});

test('candles: validation (no injection into provider URL), caching saves quota, burst gate, provider error surfaced, key needed', async () => {
  const m = await mock(), { app, port } = await boot(m);
  try {
    for (const q of ['tf=M2', 'tf=M5%26apikey%3Dx', 'tf=__proto__', 'tf=constructor', 'tf=m5', 'tf=M5&n=10', 'tf=M5&n=9999', 'tf=M5&n=1.5', 'tf=M5&n=abc']) assert.equal((await raw(port, '/api/candles?' + q)).status, 400, q);
    assert.equal(m.calls.length, 0, 'nothing invalid reached the provider');
    const a = await raw(port, '/api/candles?tf=H1&n=100'), b = await raw(port, '/api/candles?tf=H1&n=100'); assert.equal(a.json.cached, false); assert.equal(b.json.cached, true); assert.equal(m.calls.length, 1, 'second call served from cache');
    const c = await raw(port, '/api/candles?tf=H1&n=150'); assert.equal(c.status, 429, 'different n within 5s burst gate'); assert.equal(m.calls.length, 1);
    m.set('err'); const e = await raw(port, '/api/candles?tf=M15&n=100'); assert.equal(e.status, 502); assert.match(e.json.error, /429/); assert.ok(!e.body.includes('KEY123456'));
  } finally { await app.stop(); }
  const nk = await boot(m, { TWELVEDATA_API_KEY: '' }); try { assert.equal((await raw(nk.port, '/api/candles?tf=M5')).status, 503); } finally { await nk.app.stop(); m.srv.closeAllConnections?.(); m.srv.close(); }
});

test('candles + health are publicly readable (no login) and never carry secrets', async () => {
  const m = await mock(), { app, port } = await boot(m, { PUBLIC_DEMO: '1' });
  try { for (const p of ['/api/candles?tf=M5', '/api/health']) { const r = await raw(port, p); assert.notEqual(r.status, 401, p); assert.notEqual(r.status, 302, p); assert.ok(!JSON.stringify(r).includes('apikey'), p); } } finally { await app.stop(); m.srv.closeAllConnections?.(); m.srv.close(); }
});

test('health: reports components truthfully', async () => {
  const m = await mock(), { app, port } = await boot(m);
  try {
    let h = (await raw(port, '/api/health')).json; assert.equal(h.database.ok, true); assert.equal(h.server.ok, true); assert.equal(h.marketData.status, 'connecting'); assert.equal(h.telegram.configured, false); assert.equal(h.analysis.lastDecisionAt, null);
    await app.pollOnce(); h = (await raw(port, '/api/health')).json; assert.ok(['connected', 'stale'].includes(h.marketData.status)); assert.ok(h.marketData.lastOkAt);
    m.set('err'); await app.pollOnce(); h = (await raw(port, '/api/health')).json; assert.equal(h.marketData.status, 'error'); assert.ok(h.marketData.failures >= 1);
  } finally { await app.stop(); m.srv.closeAllConnections?.(); m.srv.close(); }
});

test('MACD: matches independent EMA definition; flat series -> zero; snapshot guards short input', () => {
  const v = Array.from({ length: 120 }, (_, i) => 1.1 + 0.0002 * Math.sin(i / 5) + 0.00001 * i), M = ind.macd(v);
  const ref = (p) => { const k = 2 / (p + 1); let e = v[0]; const o = [e]; for (let i = 1; i < v.length; i++) { e = v[i] * k + e * (1 - k); o.push(e); } return o; }, e12 = ref(12), e26 = ref(26);
  for (const i of [30, 60, 119]) assert.ok(Math.abs(M.line[i] - (e12[i] - e26[i])) < 1e-12); assert.ok(Math.abs(M.hist[119] - (M.line[119] - M.signal[119])) < 1e-12);
  const f = ind.macd(new Array(80).fill(1.1)); assert.ok(f.line.every((x) => Math.abs(x) < 1e-15)); assert.equal(ind.snapshot(new Array(10).fill({ o: 1, h: 1, l: 1, c: 1 })), null);
  const up = Array.from({ length: 300 }, (_, i) => { const c = 1.0 + i * 0.0002; return { t: new Date(i * 3e5).toISOString(), o: c - 0.0001, h: c + 0.0001, l: c - 0.0002, c }; }), s = ind.snapshot(up);
  assert.equal(s.trend, 'up'); assert.equal(s.sentimentLabel, 'BULLISH'); assert.ok(s.rsi > 55 && s.macd > 0 && s.ema200Reliable);
});

test('backtest stats: totalReturn, avgR consistent with trades; decision exposes indicators + confidence formula', () => {
  const rng = (sd) => { let s = sd >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32; }, r = rng(7); let p = 1.1; const cs = [];
  for (let i = 0; i < 1500; i++) { const o = p, c = o + 0.00012 * Math.sin(i / 9) + (r() - 0.5) * 0.0008; cs.push({ t: new Date(Date.UTC(2026, 0, 13) + i * 3e5).toISOString(), o, h: Math.max(o, c) + r() * 0.00024, l: Math.min(o, c) - r() * 0.00024, c }); p = c; }
  const a = bt.run(cs), b = bt.run(cs); assert.deepStrictEqual(a, b, 'fully reproducible'); const s = a.stats;
  assert.ok(Math.abs(s.totalReturnPct - (s.net / a.settings.startBalance) * 100) < 1e-9); assert.ok(Math.abs(s.balance - (a.settings.startBalance + s.net)) < 1e-6);
  const sumR = a.trades.length === s.trades ? a.trades.reduce((x, t) => x + t.rMult, 0) / s.trades : null; if (sumR !== null) assert.ok(Math.abs(sumR - s.avgR) < 1e-9);
  const { decide, DEFAULTS } = require('../lib/analysis'); const d = decide({ c: cs.slice(0, 300), now: Date.parse(cs[299].t) + 360000, settings: DEFAULTS, events: [], calendarFresh: false, skipFresh: true, account: { halted: false, openPos: false, dailyLossPct: 0 } });
  assert.ok(d.indicators && Number.isFinite(d.indicators.rsi)); assert.match(d.confidenceFormula, /×/);
});
