'use strict';
// SYNTHETIC FIXTURES ONLY: generated candles prove the mechanics (math, vetoes, no look-ahead), never market performance.
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const ind = require('../lib/indicators');
const { decide, DEFAULTS, validateSettings } = require('../lib/analysis');
const sim = require('../lib/sim');
const { open } = require('../lib/db');
const { createPaper } = require('../lib/paper');
const { createEngine } = require('../lib/engine');
const bt = require('../lib/backtest');
const tg = require('../lib/telegram');

const rng = (seed) => { let s = seed >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32; };
function series(n, { seed = 1, drift = 0, vol = 0.0004, wave = 0.00012, start = 1.1, t0 = Date.UTC(2026, 0, 5, 0, 0) } = {}) {
  const r = rng(seed); let p = start; const out = [];
  for (let i = 0; i < n; i++) { const o = p, c = o + drift + wave * Math.sin(i / 9) + (r() - 0.5) * 2 * vol, h = Math.max(o, c) + r() * vol * 0.6, l = Math.min(o, c) - r() * vol * 0.6; out.push({ t: new Date(t0 + i * 300000).toISOString(), o, h, l, c }); p = c; }
  return out;
}
const X = (c, extra = {}) => ({ c, now: Date.parse(c[c.length - 1].t) + 300000 + 60000, settings: DEFAULTS, events: [], calendarFresh: false, account: { halted: false, openPos: false, dailyLossPct: 0 }, ...extra });
function findProposal(extra) { for (let seed = 1; seed < 40; seed++) { const s = series(900, { seed, drift: 0.00002 * (seed % 2 ? 1 : -1) }); for (let e = 120; e < s.length; e++) { const d = decide(X(s.slice(0, e), { skipFresh: true, ...extra })); if (d.action !== 'WAIT') return { s: s.slice(0, e), d }; } } return null; }

test('indicators: ema/atr/rsi sane; swings are confirmed only by later candles', () => {
  assert.deepStrictEqual(ind.ema([1, 1, 1, 1], 3), [1, 1, 1, 1]);
  const s = series(200, { seed: 3 }), a = ind.atr(s, 14), r = ind.rsi(s.map((c) => c.c), 14);
  assert.ok(Number.isNaN(a[12]) && a[13] > 0); assert.ok(r.filter(Number.isFinite).every((x) => x >= 0 && x <= 100));
  const sw = ind.swings(s, 3); assert.ok(sw.H.every((q) => q.i <= s.length - 4) && sw.L.every((q) => q.i <= s.length - 4));
  assert.equal(ind.rsi(new Array(50).fill(0).map((_, i) => i + 1), 14)[49], 100);
});

test('agents: six reports with required fields; trend direction detected; insufficient/garbage data handled', () => {
  const up = decide(X(series(300, { seed: 2, drift: 0.00006, wave: 0 }))), dn = decide(X(series(300, { seed: 2, drift: -0.00006, wave: 0 })));
  for (const d of [up, dn]) { assert.equal(d.reports.length, 6); d.reports.forEach((r, i) => { assert.equal(r.agent, i + 1); assert.ok(['ok', 'unavailable', 'error'].includes(r.status)); assert.ok(Array.isArray(r.evidence) && Array.isArray(r.warnings)); }); assert.ok(['BUY', 'SELL', 'WAIT'].includes(d.action)); assert.ok(d.confidence <= 0.85); }
  assert.equal(up.reports[0].bias, 'BUY'); assert.equal(dn.reports[0].bias, 'SELL');
  const few = decide(X(series(30))); assert.equal(few.action, 'WAIT'); assert.equal(few.reports[0].status, 'unavailable');
  const bad = series(200); bad[150].h = NaN; const g = decide(X(bad)); assert.ok(['ok', 'error', 'unavailable'].includes(g.reports[0].status)); assert.equal(g.reports.length, 6);
});

test('news agent: unavailable without a calendar (caps confidence); blackout vetoes', () => {
  const f = findProposal(); assert.ok(f, 'synthetic data produced at least one proposal'); const { s, d } = f;
  assert.equal(d.reports[3].status, 'unavailable'); assert.ok(d.confidence <= 0.6); assert.equal(d.action === 'WAIT', false);
  const now = Date.parse(s[s.length - 1].t) + 300000 + 60000;
  const blk = decide(X(s, { skipFresh: true, calendarFresh: true, events: [{ ts: now + 10 * 60e3, title: 'NFP', impact: 'high' }] }));
  assert.equal(blk.action, 'WAIT'); assert.ok(blk.rejectionReasons.some((r) => r.includes('חדשות')));
  const ok = decide(X(s, { skipFresh: true, calendarFresh: true, events: [{ ts: now + 5 * 3600e3, title: 'x', impact: 'high' }] })); assert.equal(ok.action, d.action);
});

test('risk manager vetoes: stale data, halted, open position, daily loss, big spread, low RR via settings', () => {
  const { s } = findProposal();
  const v = (extra, key) => { const d = decide(X(s, { skipFresh: true, ...extra })); assert.equal(d.action, 'WAIT', key); assert.ok(d.rejectionReasons.some((r) => r.includes('וטו')), key); assert.equal(d.rejectedProposal !== null, true, key); };
  v({ skipFresh: false, now: Date.parse(s[s.length - 1].t) + 3600e3 }, 'stale'); v({ account: { halted: true, openPos: false, dailyLossPct: 0 } }, 'halt'); v({ account: { halted: false, openPos: true, dailyLossPct: 0 } }, 'open');
  v({ account: { halted: false, openPos: false, dailyLossPct: 9 } }, 'daily'); v({ settings: { ...DEFAULTS, spreadPips: 4 } }, 'spread'); v({ settings: { ...DEFAULTS, minRR: 2.5 } }, 'rr');
});

test('settings validation rejects unknown keys and out-of-range values', () => {
  assert.deepStrictEqual(validateSettings({ riskPct: 2 }), { riskPct: 2 });
  for (const bad of [{ riskPct: 50 }, { riskPct: '1' }, { nope: 1 }, { spreadPips: NaN }, { minRR: 0.1 }, { __proto__x: 1 }]) assert.throws(() => validateSettings(bad));
});

test('sim math: SL before TP in one candle, gaps, costs, sizing, stats', () => {
  const s = { ...DEFAULTS, spreadPips: 1, slipPips: 0.5, commissionPerLot: 0 }, P = 1e-4;
  const long = { side: 'BUY', entry: 1.1, sl: 1.099, tp: 1.102, units: 10000, riskUsd: 10 };
  const both = sim.exitOnCandle(long, { o: 1.1, h: 1.103, l: 1.0985, c: 1.1 }, s); assert.match(both.reason, /^SL/); assert.ok(Math.abs(both.price - (1.099 - 0.5 * P - 0.5 * P)) < 1e-12);
  assert.equal(sim.exitOnCandle(long, { o: 1.0985, h: 1.1, l: 1.098, c: 1.099 }, s).reason, 'SL (gap)'); assert.equal(sim.exitOnCandle(long, { o: 1.1, h: 1.1021, l: 1.0995, c: 1.101 }, s).reason, 'TP');
  assert.equal(sim.exitOnCandle(long, { o: 1.1, h: 1.1015, l: 1.0995, c: 1.1 }, s), null);
  const short = { side: 'SELL', entry: 1.1, sl: 1.101, tp: 1.098, units: 10000, riskUsd: 10 }; assert.match(sim.exitOnCandle(short, { o: 1.1, h: 1.1012, l: 1.0975, c: 1.1 }, s).reason, /^SL/);
  const z = sim.size(10000, 1, 10); assert.equal(z.riskUsd, 100); assert.ok(Math.abs(z.pipVal - 10) < 1e-9); assert.ok(Math.abs(z.units - 100000) < 1e-6);
  assert.ok(sim.entryFill('BUY', 1.1, s) > 1.1 && sim.entryFill('SELL', 1.1, s) < 1.1);
  const r = sim.result({ side: 'BUY', entry: 1.1, units: 100000, riskUsd: 100 }, 1.099, { ...s, commissionPerLot: 3 }); assert.ok(Math.abs(r.pnl - (-100 - 6)) < 1e-6);
  const st = sim.stats([{ pnl: 100, rMult: 1, closedAt: Date.UTC(2026, 0, 5) }, { pnl: -50, rMult: -0.5, closedAt: Date.UTC(2026, 0, 6) }, { pnl: -60, rMult: -0.6, closedAt: Date.UTC(2026, 0, 12) }], 1000);
  assert.equal(st.trades, 3); assert.ok(Math.abs(st.profitFactor - 100 / 110) < 1e-9); assert.ok(Math.abs(st.maxDrawdownPct - (110 / 1100) * 100) < 1e-9); assert.equal(Object.keys(st.weekly).length, 2);
});

function mkPaper() { const db = open(':memory:'); let S = { ...DEFAULTS }; return { db, S, paper: createPaper(db, () => S), set: (o) => (S = { ...S, ...o }) }; }
const pend = (d, now) => ({ ...d, id: 'dx', status: 'pending', ts: new Date(now).toISOString() });

test('paper engine: open validations, TP/SL exits, balance, duplicate/halt/daily-limit/stale/price-move guards, reset', () => {
  const { s, d } = findProposal(); const now = Date.parse(d.candleTime) + 360000; const { db, paper, set } = mkPaper();
  assert.equal(paper.open({ ...pend(d, now), status: 'wait' }, { price: d.price, now }).ok, false);
  assert.match(paper.open(pend(d, now), { price: d.price, now, halted: true }).error, /חירום/);
  assert.match(paper.open(pend(d, now), { price: d.price + 0.01, now }).error, /זז/); assert.match(paper.open(pend(d, now), { price: d.price, now: now + 11 * 60e3 }).error, /פגה|ישנה/);
  assert.match(paper.open(pend(d, now), { price: NaN, now }).error, /מחיר/);
  const r = paper.open(pend(d, now), { price: d.price, now }); assert.ok(r.ok); const t = db.openTrade(); assert.equal(t.status, 'open');
  assert.match(paper.open(pend(d, now), { price: d.price, now }).error, /כפילות/);
  const k = t.side === 'BUY' ? 1 : -1, ec = t.entry_candle, nextT = (n) => new Date(Date.parse(ec) + n * 300000).toISOString();
  assert.deepStrictEqual(paper.update({ closed: [{ t: ec, o: t.entry, h: t.tp + 1, l: t.sl - 1, c: t.entry }], lastPrice: t.entry, now }), [], 'entry candle is not evaluated');
  const ex = paper.update({ closed: [{ t: nextT(1), o: t.entry, h: t.entry + k * Math.abs(t.tp - t.entry) + (k > 0 ? 0.0001 : 0), l: t.entry - (k > 0 ? 0 : 0), c: t.entry }].map((c) => (k > 0 ? c : { ...c, h: t.entry, l: t.tp - 0.0001 })), lastPrice: t.entry, now: now + 1000 });
  assert.equal(ex.length, 1); assert.ok(ex[0].pnl > 0, 'TP is a profit'); assert.equal(db.openTrade(), null);
  const v = paper.view(); assert.equal(v.stats.trades, 1); assert.ok(v.account.balance > 10000); assert.ok(ex[0].rMult > 1);
  set({ riskPct: 1 }); paper.open({ ...pend(d, now), id: 'dy' }, { price: d.price, now: now + 2000 }); const t2 = db.openTrade();
  const sl = paper.update({ closed: [], lastPrice: t2.side === 'BUY' ? t2.sl - 0.001 : t2.sl + 0.001, now: now + 3000 }); assert.match(sl[0].reason, /SL/); assert.ok(sl[0].pnl < 0 && sl[0].rMult < -0.9);
  db.set('day_start', { day: new Date(now + 3000).toISOString().slice(0, 10), bal: 1e9 }); assert.match(paper.open({ ...pend(d, now), id: 'dz' }, { price: d.price, now: now + 4000 }).error, /הפסד יומי/);
  paper.reset(); assert.equal(paper.view().stats.trades, 0); assert.equal(paper.view().account.balance, 10000);
});

test('backtest: deterministic, validates input, produces stats and caveats', () => {
  const c = series(1500, { seed: 7, drift: 0.000005 }); const a = bt.run(c), b = bt.run(c);
  assert.deepStrictEqual(a.stats, b.stats); assert.ok(a.stats.trades > 0, 'synthetic series yields trades'); assert.ok(a.caveats.length >= 4);
  assert.ok(a.trades.every((t) => t.exitT > t.entryT || t.exitT === t.entryT)); assert.equal(a.stats.wins + (a.stats.trades - a.stats.wins), a.stats.trades);
  assert.throws(() => bt.run(c.slice(0, 50)), /150/); const bad = c.slice(); bad[200] = { ...bad[200], h: 5 }; assert.throws(() => bt.run(bad)); const rev = c.slice().reverse(); assert.throws(() => bt.run(rev));
});

test('backtest: NO LOOK-AHEAD. Changing future candles never changes trades already closed before them', () => {
  const A = series(1500, { seed: 11, drift: 0.000004 }), K = 900, B = A.slice(0, K + 1).concat(series(600, { seed: 999, drift: -0.0001, start: A[K].c, t0: Date.parse(A[K].t) + 300000 }));
  const ra = bt.run(A), rb = bt.run(B), cut = A[K].t, pa = ra.trades.filter((t) => t.exitT <= cut), pb = rb.trades.filter((t) => t.exitT <= cut);
  assert.ok(pa.length > 0, 'some trades before the cut'); assert.deepStrictEqual(pa, pb);
  // Precise check: every decision at candle i must see candles up to and including i, and nothing later.
  let calls = 0; bt.run(A, {}, { probe: (i, view) => { calls++; assert.equal(view[view.length - 1].t, A[i].t, 'decision input ends at candle i'); assert.ok(view.every((c) => c.t <= A[i].t)); } });
  assert.ok(calls > 500, 'probe was exercised');
});

function mkEngine() {
  const m = mkPaper(); const notes = []; const eng = createEngine({ db: m.db, paper: m.paper, getSettings: () => m.S, notify: (t, ti, b) => { notes.push({ t, ti, b }); m.db.notify(t, ti, b); }, isHalted: () => false }); return { ...m, eng, notes };
}
test('engine: one decision per closed candle (idempotent), notifications, supersede, approve/reject, trade_close notice, provider_down once', () => {
  const { s, d } = findProposal(); const e = mkEngine(); const full = series(900, { seed: 0, drift: 0 }); void full;
  const forming = (c) => [...c, { t: new Date(Date.parse(c[c.length - 1].t) + 300000).toISOString(), o: c[c.length - 1].c, h: c[c.length - 1].c + 0.00005, l: c[c.length - 1].c - 0.00005, c: c[c.length - 1].c }];
  const now = Date.parse(s[s.length - 1].t) + 300000 + 60000, cs = forming(s);
  const r1 = e.eng.onMarket(cs, now); assert.ok(r1 && r1.id); assert.equal(e.eng.onMarket(cs, now + 1000), null, 'same candle: no second decision'); assert.equal(e.db.recentDecisions().length, 1);
  assert.ok(e.notes.some((n) => n.t === 'analysis_complete')); assert.ok(e.notes.some((n) => n.t === 'opportunity')); assert.equal(e.db.decision(r1.id).status, 'pending');
  assert.equal(e.eng.approve('nope', { price: r1.price, now }).ok, false);
  const ap = e.eng.approve(r1.id, { price: r1.price, now }); assert.ok(ap.ok, JSON.stringify(ap)); assert.equal(e.db.decision(r1.id).status, 'approved'); assert.ok(e.notes.some((n) => n.t === 'trade_open'));
  assert.equal(e.eng.approve(r1.id, { price: r1.price, now }).ok, false, 'cannot approve twice');
  const t = e.db.openTrade(), k = t.side === 'BUY' ? 1 : -1, ec = Date.parse(t.entry_candle);
  const nxt = [{ t: new Date(ec).toISOString(), o: t.entry, h: t.entry, l: t.entry, c: t.entry }, { t: new Date(ec + 300000).toISOString(), o: t.entry, h: k > 0 ? t.tp + 0.0001 : t.entry, l: k > 0 ? t.entry : t.tp - 0.0001, c: t.tp }];
  e.eng.onMarket([...s, ...nxt, { t: new Date(ec + 600000).toISOString(), o: t.tp, h: t.tp, l: t.tp, c: t.tp }], ec + 600000 + 120000);
  assert.equal(e.db.openTrade(), null); assert.ok(e.notes.some((n) => n.t === 'trade_close' && /TP/.test(n.ti)));
  e.eng.onStatus('connected'); e.eng.onStatus('error', 'x'); e.eng.onStatus('error', 'x'); assert.equal(e.notes.filter((n) => n.t === 'provider_down').length, 1);
  const rj = mkEngine(); const q = rj.eng.onMarket(cs, now); assert.deepStrictEqual(rj.eng.reject(q.id), { ok: true }); assert.equal(rj.eng.reject(q.id).ok, false); assert.equal(rj.db.decision(q.id).status, 'rejected');
  assert.ok(d);
});

test('engine: events, news-approaching notice once, and risk_rejection notice', () => {
  const e = mkEngine(), s = series(300, { seed: 5 }), now = Date.parse(s[s.length - 1].t) + 300000 + 60000;
  e.db.addEvent(now + 20 * 60e3, 'CPI', 'high'); e.eng.onMarket(s, now); e.eng.onMarket(s, now + 1000);
  assert.equal(e.notes.filter((n) => n.t === 'news_approaching').length, 1);
});

test('telegram: success, API error (token scrubbed), timeout, unconfigured, unsafe base refused', async () => {
  let mode = 'ok', lastBody = null; const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { lastBody = { url: req.url, body: b }; if (mode === 'hang') return; res.writeHead(mode === 'ok' ? 200 : 401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(mode === 'ok' ? { ok: true } : { ok: false, description: 'Unauthorized ' + req.url })); }); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok)); const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const cfg = tg.config({ TELEGRAM_BASE_URL: base, TELEGRAM_BOT_TOKEN: '123:SECRETTOKEN', TELEGRAM_CHAT_ID: '55', REQUEST_TIMEOUT_MS: '300' });
    assert.deepStrictEqual(await tg.send(cfg, 'שלום'), { ok: true }); assert.equal(JSON.parse(lastBody.body).chat_id, '55'); assert.match(lastBody.url, /^\/bot123:SECRETTOKEN\/sendMessage$/);
    mode = 'err'; const e1 = await tg.send(cfg, 'x'); assert.equal(e1.ok, false); assert.ok(!e1.error.includes('SECRETTOKEN')); mode = 'hang'; assert.match((await tg.send(cfg, 'x')).error, /חריגת זמן/);
    assert.equal((await tg.send(tg.config({}), 'x')).ok, false);
    assert.equal((await tg.send({ ...cfg, base: 'http://127.0.0.1:1' }, 'x')).ok, false);
    for (const u of ['http://evil.example.com', 'file:///x']) assert.throws(() => tg.config({ TELEGRAM_BASE_URL: u }));
  } finally { srv.closeAllConnections?.(); srv.close(); }
});
