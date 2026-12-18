'use strict';
// Reliability & validation tests. ALL market data here is SYNTHETIC and all providers are LOCAL MOCKS: these tests prove the validation
// machinery is correct and honest (status logic, accounting, leakage, failure handling). They say NOTHING about real-market performance.
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { createApp } = require('../server.js');
const { decide, DEFAULTS } = require('../lib/analysis');
const V = require('../lib/validation');
const { S, CRITERIA } = V;
const sim = require('../lib/sim');
const bt = require('../lib/backtest');
const { open } = require('../lib/db');
const { createPaper } = require('../lib/paper');
const { createEngine } = require('../lib/engine');
const { PIP } = require('../lib/indicators');

const rng = (seed) => { let s = seed >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32; };
// t0: Tuesday 2026-01-13 00:00 UTC minus n candles so the LAST index is a weekday morning
function series(n, { seed = 1, drift = 0, vol = 0.0004, wave = 0.00012, start = 1.1, t0 = Date.UTC(2026, 0, 5, 0, 0) } = {}) {
  const r = rng(seed); let p = start; const out = [];
  for (let i = 0; i < n; i++) { const o = p, c = o + drift + wave * Math.sin(i / 9) + (r() - 0.5) * 2 * vol, h = Math.max(o, c) + r() * vol * 0.6, l = Math.min(o, c) - r() * vol * 0.6; out.push({ t: new Date(t0 + i * 300000).toISOString(), o, h, l, c }); p = c; }
  return out;
}
const X = (c, extra = {}) => ({ c, now: Date.parse(c[c.length - 1].t) + 300000 + 60000, settings: DEFAULTS, events: [], calendarFresh: false, account: { halted: false, openPos: false, dailyLossPct: 0 }, ...extra });
function findSide(side, extra) { for (let seed = 1; seed < 60; seed++) { const s = series(900, { seed, drift: 0.00002 * (seed % 2 ? 1 : -1) }); for (let e = 120; e < s.length; e++) { const d = decide(X(s.slice(0, e), { skipFresh: true, ...extra })); if (d.action === side) return { s: s.slice(0, e), d }; } } return null; }
const mkDb = () => { const db = open(':memory:'); let st = { ...DEFAULTS }; const paper = createPaper(db, () => st); return { db, paper, get st() { return st; }, set: (o) => (st = { ...st, ...o }) }; };
const withDecisions = (db, n = 25) => { const s = series(400, { seed: 5, drift: 0.00001 }); for (let i = 0; i < n; i++) { const d = decide(X(s.slice(0, 150 + i), { skipFresh: true })); d.id = 'd' + i; db.insertDecision(d, d.action === 'WAIT' ? 'wait' : 'pending'); } };
const addClosed = (db, { n = 6, rMult = -1, pnl = -100, riskUsd = 100, slPips = 10, side = 'BUY', src = 'feed', start = 0 } = {}) => {
  for (let i = 0; i < n; i++) { const id = db.insertTrade({ decision_id: null, side, entry: 1.1, sl: 1.099, tp: 1.102, units: riskUsd / (slPips * PIP) / 1 * 1, risk_usd: riskUsd, sl_pips: slPips, opened_at: 1000 + i + start, entry_candle: 'x', src }); db.closeTrade(id, { exit: side === 'BUY' ? 1.1 + pnl / (riskUsd / (slPips * PIP)) : 1.1 - pnl / (riskUsd / (slPips * PIP)), at: 2000 + i + start, reason: 't', pnl, rMult, costs: 0 }); }
};
const fixedStats = (o) => ({ trades: 200, profitFactor: 1.5, maxDrawdownPct: 8, expectancy: 3, winRate: 0.5, net: 600, totalReturnPct: 6, avgR: 0.1, ...o });

// ───────── (1) market data accuracy vs independent source ─────────
test('(1) crosscheck: agreement PASSED, mismatch FAILED, unreachable/garbage NOT_TESTED, never contacts anything but the given URL', async () => {
  const mk = (body, ok = true, status = 200) => async (url, o) => { mk.calls.push({ url, redirect: o.redirect }); return { ok, status, json: async () => body }; }; mk.calls = [];
  const good = await V.crosscheck({ url: 'https://ref.example/x', ourPrice: 1.0850, fetchFn: mk({ date: '2026-01-13', rates: { USD: 1.0862 } }), now: 1 });
  assert.equal(good.ok, true); assert.equal(mk.calls[0].redirect, 'error', 'redirects refused'); assert.equal(V.judgeCrosscheck(good).status, S.P);
  const far = await V.crosscheck({ url: 'https://ref.example/x', ourPrice: 1.2, fetchFn: mk({ date: '2026-01-13', rates: { USD: 1.0862 } }) }); assert.equal(V.judgeCrosscheck(far).status, S.F);
  const inverted = await V.crosscheck({ url: 'https://ref.example/x', ourPrice: 1 / 1.0862, fetchFn: mk({ date: 'd', rates: { USD: 1.0862 } }) }); assert.equal(V.judgeCrosscheck(inverted).status, S.F, 'inverted pair is caught');
  for (const bad of [{ rates: {} }, { rates: { USD: 'x' }, date: 'd' }, { rates: { USD: 9 }, date: 'd' }, null, { rates: { USD: -1 }, date: 'd' }]) { const r = await V.crosscheck({ url: 'u', ourPrice: 1.08, fetchFn: mk(bad) }); assert.equal(r.ok, false); assert.equal(V.judgeCrosscheck(r).status, S.N, JSON.stringify(bad)); }
  const http500 = await V.crosscheck({ url: 'u', ourPrice: 1.08, fetchFn: mk({}, false, 500) }); assert.match(http500.error, /500/); assert.equal(V.judgeCrosscheck(http500).status, S.N);
  const nop = await V.crosscheck({ url: 'u', ourPrice: NaN, fetchFn: mk({ date: 'd', rates: { USD: 1.08 } }) }); assert.equal(nop.ok, false);
  const down = await V.crosscheck({ url: 'u', ourPrice: 1.08, fetchFn: async () => { throw new Error('boom'); } }); assert.equal(down.ok, false); assert.equal(V.judgeCrosscheck(down).status, S.N);
  const slow = await V.crosscheck({ url: 'u', ourPrice: 1.08, timeout: 30, fetchFn: (u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' })))) }); assert.match(slow.error, /זמן/);
  assert.equal(V.judgeCrosscheck(null).status, S.N);
});

test('(1) candle integrity: clean series passes, corrupt OHLC / duplicates / spikes fail, too few = INSUFFICIENT', () => {
  const ok = series(300, { seed: 2, t0: Date.UTC(2026, 0, 6, 0, 0) });
  assert.equal(V.candleIntegrity(ok).status, S.P); assert.equal(V.candleIntegrity(ok.slice(0, 20)).status, S.I);
  const bad = ok.map((c) => ({ ...c })); bad[100].h = bad[100].l - 0.001; assert.equal(V.candleIntegrity(bad).status, S.F);
  const dup = ok.slice(0, 120).concat([{ ...ok[119] }]); assert.equal(V.candleIntegrity(dup).status, S.F);
  const spike = ok.map((c) => ({ ...c })); spike[150].o = spike[150].o + 0.02; spike[150].h += 0.02; assert.equal(V.candleIntegrity(spike).status, S.F);
  const gap = ok.filter((_, i) => i % 7 !== 3); assert.equal(V.candleIntegrity(gap).status, S.F, 'unexpected missing candles detected');
});

// ───────── (2) six agents execution/output validation ─────────
test('(2) agents: INSUFFICIENT with few decisions, PASSED on schema-valid runs, FAILED on missing report / bad schema / agent error', () => {
  const m = mkDb(); assert.equal(V.agentExecution(m.db).status, S.I);
  withDecisions(m.db, 25); const r = V.agentExecution(m.db); assert.equal(r.status, S.P, r.detail); assert.equal(Object.keys(r.metrics.perAgent).length, 6);
  const tamper = (fn) => { const t = mkDb(); withDecisions(t.db, 25); const row = t.db.raw.prepare('SELECT id,json FROM decisions LIMIT 1').get(); const j = JSON.parse(row.json); fn(j); t.db.raw.prepare('UPDATE decisions SET json=? WHERE id=?').run(JSON.stringify(j), row.id); return V.agentExecution(t.db); };
  assert.equal(tamper((j) => j.reports.pop()).status, S.F);
  assert.equal(tamper((j) => { j.reports[1].score = 'x'; }).status, S.F);
  assert.equal(tamper((j) => { j.reports[2].bias = 'MOON'; }).status, S.F);
  assert.equal(tamper((j) => { j.confidence = 0.99; }).status, S.F, 'confidence above the documented cap');
  assert.equal(tamper((j) => { j.reports[0].status = 'error'; }).status, S.F, 'an agent that errored is surfaced, not hidden');
});

// ───────── (3) BUY / SELL / WAIT logic ─────────
test('(3) decision logic: BUY and SELL carry full proposals; every veto condition yields WAIT with a reason; WAIT never has an order', () => {
  const b = findSide('BUY'), s = findSide('SELL'); assert.ok(b && s, 'fixtures with BUY and SELL exist');
  for (const [side, f] of [['BUY', b], ['SELL', s]]) {
    const p = f.d.proposal, k = side === 'BUY' ? 1 : -1; assert.equal(p.side, side);
    assert.ok(k * (p.tp - p.entry) > 0 && k * (p.entry - p.sl) > 0, side + ': TP on profit side, SL on loss side');
    assert.ok(Math.abs(p.tp - p.entry) / Math.abs(p.entry - p.sl) >= DEFAULTS.minRR - 1e-9, 'R:R meets minimum'); assert.ok(f.d.risk.approved === true && f.d.confidence > 0 && f.d.confidence <= 0.85);
  }
  const base = X(b.s, { skipFresh: true });
  const veto = (ex, re) => { const d = decide({ ...base, ...ex }); assert.equal(d.action, 'WAIT', JSON.stringify(Object.keys(ex))); assert.ok(!d.proposal, 'no order on WAIT'); assert.ok(d.rejectionReasons && d.rejectionReasons.length || d.reasons, 'a reason is given'); return d; };
  veto({ account: { halted: true, openPos: false, dailyLossPct: 0 } }); veto({ account: { halted: false, openPos: true, dailyLossPct: 0 } }); veto({ account: { halted: false, openPos: false, dailyLossPct: 99 } });
  veto({ settings: { ...DEFAULTS, minRR: 50 } }); veto({ skipFresh: false, now: base.now + 3 * 3600e3 }, /ישנים|טרי/);
  assert.equal(decide(X(series(20))).action, 'WAIT'); const nan = b.s.map((c) => ({ ...c })); nan[nan.length - 2].c = NaN; assert.ok(['BUY', 'SELL', 'WAIT'].includes(decide({ ...base, c: nan }).action));
  const flat = series(300, { seed: 9, drift: 0, wave: 0, vol: 0.000005 }); assert.equal(decide(X(flat, { skipFresh: true })).action, 'WAIT', 'no volatility/no trend -> WAIT');
});

// ───────── (4) backtest realism: spreads, commissions, slippage ─────────
test('(4) costs: exact trade accounting; spread/slippage/commission each strictly reduce results; gaps and SL-first rules', () => {
  const s0 = { spreadPips: 1, slipPips: 0.5, commissionPerLot: 7 }, pos = { side: 'BUY', entry: 1.1, sl: 1.099, tp: 1.102, units: 100000, riskUsd: 100 };
  const tp = sim.exitOnCandle(pos, { o: 1.1, h: 1.1025, l: 1.1, c: 1.102 }, s0); assert.equal(tp.reason, 'TP'); assert.ok(Math.abs(tp.price - (1.102 - 0.5 * PIP)) < 1e-12, 'exit pays half-spread');
  const both = sim.exitOnCandle(pos, { o: 1.1, h: 1.1025, l: 1.0985, c: 1.1 }, s0); assert.equal(both.reason, 'SL', 'SL assumed first when both touched');
  const gap = sim.exitOnCandle(pos, { o: 1.095, h: 1.096, l: 1.094, c: 1.095 }, s0); assert.equal(gap.reason, 'SL (gap)'); assert.ok(gap.price < 1.095, 'fills at the gap price, not at the stop');
  const r = sim.result(pos, tp.price, s0); const grossPips = (tp.price - 1.1) / PIP; assert.ok(Math.abs(r.pnl - (grossPips * 10 - 14)) < 1e-6, 'pnl = pips*pipValue - 2*7$/lot'); assert.equal(r.commission, 14);
  const e = sim.entryFill('BUY', 1.1, s0); assert.ok(Math.abs(e - (1.1 + 1 * PIP)) < 1e-12); assert.ok(sim.entryFill('SELL', 1.1, s0) < 1.1);
  const sz = sim.size(10000, 1, 10); assert.ok(Math.abs(sz.units * PIP * 10 - 100) < 1e-6, 'units * pipValue * stop = risk');
  const c = series(1500, { seed: 7, drift: 0.000005 }), run = (o) => bt.run(c, o).stats;
  const free = run({ spreadPips: 0, slipPips: 0, commissionPerLot: 0 }), sp = run({ spreadPips: 2, slipPips: 0, commissionPerLot: 0 }), sl = run({ spreadPips: 0, slipPips: 1, commissionPerLot: 0 }), cm = run({ spreadPips: 0, slipPips: 0, commissionPerLot: 7 });
  for (const [n, x] of [['spread', sp], ['slippage', sl], ['commission', cm]]) assert.ok(x.net < free.net, n + ' lowers net result (' + x.net.toFixed(0) + ' vs ' + free.net.toFixed(0) + ')');
  assert.ok(free.trades > 20, 'enough synthetic trades to compare');
});

// ───────── (5) look-ahead & data leakage ─────────
test('(5) leakage: OOS result does not depend on earlier in-sample candles; in-sample does not depend on OOS candles; split is chronological', () => {
  const A = series(1400, { seed: 21, drift: 0.000004 }), sa = V.splitRun(A, DEFAULTS), cut = sa.cutIndex;
  assert.equal(cut, Math.floor(1400 * 0.7)); assert.equal(sa.cutTime, A[cut].t);
  const B = A.map((c, i) => (i < cut - 60 ? { ...c, o: c.o + 0.02, h: c.h + 0.02, l: c.l + 0.02, c: c.c + 0.02 } : c)), sb = V.splitRun(B, DEFAULTS);
  assert.deepStrictEqual(sb.outOfSample.stats, sa.outOfSample.stats, 'changing data > 60 candles before the cut cannot change OOS');
  const F = A.slice(0, cut).concat(series(1400 - cut, { seed: 77, drift: -0.0002, start: A[cut - 1].c, t0: Date.parse(A[cut].t) })), sf = V.splitRun(F, DEFAULTS);
  assert.deepStrictEqual(sf.inSample.stats, sa.inSample.stats, 'changing the future cannot change in-sample'); assert.equal(sa.inSample.period.to, A[cut - 1].t); assert.equal(sa.outOfSample.period.from, A[cut].t);
  const seen = []; bt.run(A.slice(cut - 60), {}, { probe: (i, view) => seen.push(view[view.length - 1].t) }); assert.ok(seen.length > 100);
  assert.throws(() => V.splitRun(A.slice(0, 200), DEFAULTS), /מספיק/);
  const shuffled = A.slice(); [shuffled[300], shuffled[301]] = [shuffled[301], shuffled[300]]; assert.throws(() => bt.run(shuffled), undefined, 'unordered candles rejected rather than silently sorted');
});

// ───────── (6) out-of-sample judgement ─────────
test('(6) judge/judgeSplit: thresholds exact; OOS degradation fails; INSUFFICIENT/NOT_TESTED never reported as passed', () => {
  assert.equal(V.judge(fixedStats(), 100, 'x').status, S.P); assert.equal(V.judge(fixedStats({ trades: 99 }), 100, 'x').status, S.I); assert.equal(V.judge(null, 100, 'x').status, S.I);
  assert.equal(V.judge(fixedStats({ profitFactor: 1.19 }), 100, 'x').status, S.F); assert.equal(V.judge(fixedStats({ profitFactor: 1.2 }), 100, 'x').status, S.P); assert.equal(V.judge(fixedStats({ profitFactor: null }), 100, 'x').status, S.F);
  assert.equal(V.judge(fixedStats({ maxDrawdownPct: 20.1 }), 100, 'x').status, S.F); assert.equal(V.judge(fixedStats({ expectancy: 0 }), 100, 'x').status, S.F); assert.equal(V.judge(fixedStats({ expectancy: -1 }), 100, 'x').status, S.F);
  const mk = (ins, oos) => ({ inSample: { stats: ins, period: { from: '2026-01-01T00:00', to: '2026-02-01T00:00' } }, outOfSample: { stats: oos, period: { from: '2026-02-01T00:00', to: '2026-03-01T00:00' } } });
  let [a, b] = V.judgeSplit(mk(fixedStats({ profitFactor: 2 }), fixedStats({ trades: 40, profitFactor: 1.5 }))); assert.equal(a.status, S.P); assert.equal(b.status, S.P);
  [a, b] = V.judgeSplit(mk(fixedStats({ profitFactor: 3 }), fixedStats({ trades: 40, profitFactor: 1.3 }))); assert.equal(b.status, S.F, 'OOS PF below half of in-sample PF = suspected overfit'); assert.match(b.detail, /התאמת יתר/);
  [a, b] = V.judgeSplit(mk(fixedStats({ trades: 50 }), fixedStats({ trades: 29 }))); assert.equal(a.status, S.I); assert.equal(b.status, S.I);
  [a, b] = V.judgeSplit(mk(fixedStats({ profitFactor: 0.8 }), fixedStats({ trades: 40, profitFactor: 1.4 }))); assert.equal(a.status, S.F); assert.equal(b.status, S.P); assert.match(b.detail, /המדגם הפנימי לא עבר/);
  [a, b] = V.judgeSplit(null); assert.equal(a.status, S.N); assert.equal(b.status, S.N);
});

// ───────── (7) forward testing in paper mode ─────────
function fwdEngine({ halted = false } = {}) {
  const m = mkDb(), notes = []; let h = halted;
  const eng = createEngine({ db: m.db, paper: m.paper, getSettings: () => m.st, notify: (t, ti, b) => notes.push({ t, ti, b }), isHalted: () => h });
  return { ...m, eng, notes, halt: (x) => (h = x) };
}
const forming = (c) => [...c, { t: new Date(Date.parse(c[c.length - 1].t) + 300000).toISOString(), o: c[c.length - 1].c, h: c[c.length - 1].c + 0.00005, l: c[c.length - 1].c - 0.00005, c: c[c.length - 1].c }];
test('(7) forward mode: off by default (manual approval needed); on -> paper trade tagged auto; never when halted; one open trade only; stats kept separate', () => {
  const f = findSide('BUY') || findSide('SELL'); const now = Date.parse(f.s[f.s.length - 1].t) + 360000, cs = forming(f.s);
  const off = fwdEngine(); const d0 = off.eng.onMarket(cs, now); assert.equal(off.db.decision(d0.id).status, 'pending'); assert.equal(off.db.openTrade(), null, 'forward mode off: nothing opens without a human');
  const on = fwdEngine(); on.db.set('forward_auto', true); const d1 = on.eng.onMarket(cs, now); const t = on.db.openTrade(); assert.ok(t, 'auto paper trade opened'); assert.equal(t.src, 'auto'); assert.equal(on.db.decision(d1.id).status, 'approved');
  assert.equal(on.db.allTrades().length, 1);
  assert.equal(on.eng.approve(d1.id, { price: d1.price, now, src: 'auto' }).ok, false, 'no duplicate');
  const hl = fwdEngine({ halted: true }); hl.db.set('forward_auto', true); hl.eng.onMarket(cs, now); assert.equal(hl.db.openTrade(), null, 'emergency halt blocks auto trades');
  const manual = fwdEngine(); manual.db.set('forward_auto', true); const dm = manual.eng.onMarket(cs, now); manual.paper.closeManual({ price: dm.price, now }); // manual close of the auto trade
  addClosed(manual.db, { n: 3, src: 'feed', start: 5000 }); assert.equal(manual.db.closedBySrc('auto').length, 1); assert.equal(manual.db.closedBySrc('feed').length, 3, 'manual trades are not mixed into the forward test');
  const grep = fs.readFileSync(path.join(__dirname, '..', 'lib', 'engine.js'), 'utf8'); assert.ok(!/broker|oanda|ig\.com|metatrader|fxcm|placeOrder/i.test(grep), 'no broker/live order code');
});
test('(7) forward judgement: NOT_TESTED until started, INSUFFICIENT with few trades/days, FAILED when losing even if early, PASSED only with enough days AND trades', () => {
  const m = mkDb(); assert.equal(V.forward(m.db, m.st).status, S.N);
  m.db.set('forward_start', Date.now() - 20 * 864e5); m.db.set('forward_auto', true); assert.equal(V.forward(m.db, m.st).status, S.I);
  addClosed(m.db, { n: 40, src: 'auto', pnl: -50, rMult: -0.5 }); const lose = V.forward(m.db, m.st); assert.equal(lose.status, S.F);
  const m2 = mkDb(); m2.db.set('forward_start', Date.now() - 20 * 864e5); addClosed(m2.db, { n: 20, src: 'auto', pnl: 150, rMult: 1.5, start: 0 }); addClosed(m2.db, { n: 20, src: 'auto', pnl: -100, rMult: -1, start: 50 });
  const w = V.forward(m2.db, m2.st); assert.equal(w.status, S.P, w.detail); assert.match(w.detail, /אינו אישור/);
  const m3 = mkDb(); m3.db.set('forward_start', Date.now() - 2 * 864e5); addClosed(m3.db, { n: 20, src: 'auto', pnl: 150, rMult: 1.5 }); addClosed(m3.db, { n: 20, src: 'auto', pnl: -100, rMult: -1, start: 50 });
  assert.equal(V.forward(m3.db, m3.st).status, S.I, 'good-looking but too short = INSUFFICIENT, not PASSED');
});

// ───────── (8) risk management & sizing ─────────
test('(8) risk: sizing equals risk% of balance for any stop; live trade matches; compliance detects oversize/oversized losses', () => {
  for (const [bal, pct, sl] of [[10000, 1, 10], [10000, 0.5, 4], [2500, 2, 25], [123456, 0.25, 7.3]]) { const z = sim.size(bal, pct, sl); assert.ok(Math.abs(z.units * PIP * sl - bal * pct / 100) < 1e-6, `${bal}/${pct}/${sl}`); }
  const f = findSide('BUY') || findSide('SELL'), m = mkDb(); const now = Date.parse(f.d.ts) + 1000, dec = { ...f.d, id: 'dx', status: 'pending', ts: new Date(now).toISOString() };
  const r = m.paper.open(dec, { price: f.d.price, now }); assert.ok(r.ok); const t = m.db.openTrade(); assert.ok(Math.abs(t.units * PIP * t.sl_pips - 10000 * 0.01) < 1e-6, 'live paper trade risks exactly riskPct'); assert.ok(Math.abs(Math.abs(t.entry - t.sl) / PIP - t.sl_pips) < 1.5, 'stop distance consistent with stored pips (entry slippage only)');
  assert.equal(V.riskCompliance(m.db, m.st).status, S.I);
  const g = mkDb(); addClosed(g.db, { n: 6, rMult: -1, pnl: -100 }); assert.equal(V.riskCompliance(g.db, g.st).status, S.P);
  const b1 = mkDb(); addClosed(b1.db, { n: 6, rMult: -1 }); addClosed(b1.db, { n: 1, rMult: -2.4, pnl: -240, start: 99 }); assert.equal(V.riskCompliance(b1.db, b1.st).status, S.F, 'loss beyond 1.5R flagged');
  const b2 = mkDb(); addClosed(b2.db, { n: 6, rMult: -1 }); b2.db.raw.prepare('UPDATE sim_trades SET units=units*3 WHERE id=1').run(); assert.equal(V.riskCompliance(b2.db, b2.st).status, S.F, 'position size not matching risk flagged');
  const st = fwdEngine(); st.db.set('balance', 9000); st.db.set('start_balance', 10000); st.db.set('day_start', { day: new Date(now).toISOString().slice(0, 10), bal: 10000 }); assert.match(st.paper.open(dec, { price: f.d.price, now }).error, /הפסד יומי/, 'daily loss limit enforced');
});

// ───────── (10) DB consistency & trade-history accuracy ─────────
test('(10) db consistency: honest history PASSES, any tampering FAILS, empty = INSUFFICIENT', () => {
  const e = mkDb(); assert.equal(V.dbConsistency(e.db, e.st).status, S.I);
  const f = findSide('BUY') || findSide('SELL'); const m = fwdEngine(); const now = Date.parse(f.s[f.s.length - 1].t) + 360000; const d = m.eng.onMarket(forming(f.s), now); m.db.set('forward_auto', false); m.eng.approve(d.id, { price: d.price, now }); m.paper.closeManual({ price: d.price + 0.0002, now: now + 5000 });
  const ok = V.dbConsistency(m.db, m.st); assert.equal(ok.status, S.P, ok.detail); assert.equal(ok.metrics.closed, 1); assert.equal(m.db.agentRunCount(d.id), 6);
  const t = (fn) => { const x = fwdEngine(); const dd = x.eng.onMarket(forming(f.s), now); x.eng.approve(dd.id, { price: dd.price, now }); x.paper.closeManual({ price: dd.price + 0.0002, now: now + 5000 }); fn(x); return V.dbConsistency(x.db, x.st); };
  assert.equal(t((x) => x.db.set('balance', x.db.get('balance') + 5)).status, S.F, 'balance edited');
  assert.equal(t((x) => x.db.raw.prepare('UPDATE sim_trades SET pnl=pnl+3').run()).status, S.F, 'trade pnl edited');
  assert.equal(t((x) => x.db.raw.prepare('UPDATE sim_trades SET exit_price=NULL').run()).status, S.F, 'missing exit');
  assert.equal(t((x) => x.db.raw.prepare('UPDATE sim_trades SET closed_at=1').run()).status, S.F, 'closed before opened');
  assert.equal(t((x) => x.db.raw.prepare('DELETE FROM agent_runs WHERE agent=3').run()).status, S.F, 'missing agent run');
  assert.equal(t((x) => x.db.insertTrade({ decision_id: null, side: 'BUY', entry: 1.1, sl: 1.09, tp: 1.12, units: 1, risk_usd: 1, sl_pips: 1, opened_at: 1, entry_candle: 'x', src: 'feed' }) && x.db.insertTrade({ decision_id: null, side: 'BUY', entry: 1.1, sl: 1.09, tp: 1.12, units: 1, risk_usd: 1, sl_pips: 1, opened_at: 2, entry_candle: 'y', src: 'feed' })).status, S.F, 'two open trades');
  assert.equal(t((x) => x.db.raw.prepare('DELETE FROM decisions').run()).status, S.F, 'orphaned trade decision');
});

// ───────── overall status honesty ─────────
test('overall: PASSED only when every check passed; any FAILED/NOT_TESTED/INSUFFICIENT blocks it; text never claims profitability', () => {
  const c = (status) => ({ id: 'x', status }), all = (st) => Array.from({ length: 5 }, () => c(st));
  assert.equal(V.overall(all(S.P)).status, S.P); assert.match(V.overall(all(S.P)).text, /אינו אישור לרווחיות/);
  for (const bad of [S.F, S.N, S.I]) { const o = V.overall([...all(S.P), c(bad)]); assert.equal(o.status, bad); assert.notEqual(o.status, S.P); }
  assert.equal(V.overall([c(S.P), c(S.F), c(S.N), c(S.I)]).status, S.F, 'FAILED dominates'); assert.equal(V.overall([c(S.P), c(S.N), c(S.I)]).status, S.N);
  const only = V.build({ view: { status: 'connected', latencyMs: 5, ageSec: 10 }, db: mkDb().db, settings: DEFAULTS, hist: null, crossRes: null, tests: null });
  assert.notEqual(only.overall.status, S.P, 'nothing tested -> not PASSED'); assert.ok(only.checks.some((k) => k.id === 'backtest' && k.status === S.N)); assert.ok(only.checks.every((k) => Object.values(S).includes(k.status)));
  const m = mkDb(); const hist = { at: 1, source: 't', candles: 1400, split: { inSample: { stats: fixedStats(), period: { from: '2026-01-01T00', to: '2026-02-01T00' } }, outOfSample: { stats: fixedStats({ trades: 40 }), period: { from: '2026-02-01T00', to: '2026-03-01T00' } }, cutTime: '2026-02-01T00', caveats: [] } };
  const bo = V.build({ view: { status: 'connected', latencyMs: 5, ageSec: 10 }, db: m.db, settings: DEFAULTS, hist, crossRes: null, tests: { at: Date.now(), tests: 10, pass: 10, fail: 0 } });
  assert.equal(bo.checks.find((k) => k.id === 'backtest').status, S.P); assert.equal(bo.checks.find((k) => k.id === 'oos').status, S.P); assert.notEqual(bo.overall.status, S.P, 'great backtest alone can never make the system PASSED (forward/crosscheck/etc. untested)');
  assert.equal(V.testReport({ at: Date.now(), tests: 10, pass: 9, fail: 1 })[0].status, S.F); assert.equal(V.testReport({ at: Date.now() - 30 * 864e5, tests: 10, pass: 10, fail: 0 })[0].status, S.I); assert.equal(V.testReport(null)[0].status, S.N);
  assert.equal(V.errorsCheck(m.db, Date.now()).status, S.P); for (let i = 0; i < 12; i++) m.db.logError('x', 'e' + i); assert.equal(V.errorsCheck(m.db, Date.now()).status, S.F);
});

// ───────── (9) API failure, missing data, server restart + validation endpoints ─────────
const H = { 'X-Requested-With': 'eurusd-ui', 'Content-Type': 'application/json' };
const call = (port, method, p, body, headers = H) => new Promise((ok, bad) => { const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: method === 'GET' ? {} : headers }, (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => { let j = null; try { j = JSON.parse(d); } catch (_) { /* */ } ok({ status: res.statusCode, json: j, body: d }); }); }); r.on('error', bad); if (body !== undefined) r.write(typeof body === 'string' ? body : JSON.stringify(body)); r.end(); });
const fmt = (t) => t.slice(0, 19).replace('T', ' ');
async function provider() {
  let mode = 'ok', calls = 0; const all = series(1800, { seed: 3, drift: 0.000002, t0: Date.UTC(2026, 0, 13, 0, 0) - 1500 * 300000 }), E = 1500; // forming candle at index E (Tuesday 00:00)
  const srv = http.createServer((req, res) => {
    calls++; const n = Number(new URL(req.url, 'http://x').searchParams.get('outputsize')) || 100; res.writeHead(200, { 'Content-Type': 'application/json' });
    if (mode === 'err') return res.end(JSON.stringify({ status: 'error', code: 429, message: 'limit' })); if (mode === 'garbage') return res.end('<html>not json');
    if (mode === 'empty') return res.end(JSON.stringify({ status: 'ok', values: [] })); if (mode === 'junk') return res.end(JSON.stringify({ status: 'ok', values: [{ datetime: 'x', open: 'a', high: 'b', low: 'c', close: 'd' }] }));
    const w = all.slice(Math.max(0, E + 1 - n), E + 1); res.end(JSON.stringify({ status: 'ok', values: w.slice().reverse().map((c) => ({ datetime: fmt(c.t), open: String(c.o), high: String(c.h), low: String(c.l), close: String(c.c) })) }));
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok)); return { srv, port: srv.address().port, set: (m) => (mode = m), calls: () => calls, now: Date.parse(all[E].t) + 60000, close: () => { srv.closeAllConnections?.(); srv.close(); } };
}
const bootApp = async (p, env = {}) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-')); const app = createApp({ CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:', AUDIT_LOG_DIR: dir, TWELVEDATA_API_KEY: 'KEY123456', TWELVEDATA_BASE_URL: `http://127.0.0.1:${p.port}`, REQUEST_TIMEOUT_MS: '1500', ...env }, { clock: () => p.now }); await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok)); return { app, dir, port: app.server.address().port }; };

test('(9) failures: provider error / garbage / empty / junk values are surfaced as FAILED/NOT_TESTED + logged, never as fake data; recovery works', async () => {
  const p = await provider(), { app, port } = await bootApp(p);
  try {
    p.set('err'); await app.pollOnce(); let v = (await call(port, 'GET', '/api/validation')).json; const api = v.checks.find((k) => k.id === 'api'); assert.equal(api.status, S.F); assert.match(api.detail, /429|limit|שגיאה/); assert.equal(app.db.candles().length, 0, 'nothing stored from a failed call');
    assert.ok(v.checks.find((k) => k.id === 'errors').metrics.count24h >= 1, 'failure logged in system_errors'); assert.notEqual(v.overall.status, S.P);
    for (const mode of ['garbage', 'empty', 'junk']) { p.set(mode); await app.pollOnce(); assert.equal(app.db.candles().length, 0, mode + ': no candles stored'); const d = (await call(port, 'GET', '/api/decision')).json; assert.ok(!d.decision || d.decision.action === 'WAIT', mode + ': no trade signal from bad data'); assert.notEqual((await call(port, 'GET', '/api/validation')).json.checks.find((k) => k.id === 'api').status, S.P, mode); }
    p.set('ok'); await app.pollOnce(); v = (await call(port, 'GET', '/api/validation')).json; assert.equal(v.checks.find((k) => k.id === 'api').status, S.P, 'recovers'); assert.ok(app.db.candles().length > 50);
    assert.ok(!JSON.stringify(v).includes('KEY123456'), 'key never in validation output');
  } finally { await app.stop(); p.close(); }
});

test('(9) restart: halt flag, open paper trade, forward mode, balance and history persist across a server restart; no duplicate decision', async () => {
  const p = await provider(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-db-')), dbf = path.join(dir, 'a.db'); let port, app;
  ({ app, port } = await bootApp(p, { DB_PATH: dbf }));
  try {
    await app.pollOnce(); const dec = (await call(port, 'GET', '/api/decision')).json.decision; assert.ok(dec); let opened = null;
    if (dec.status === 'pending') { assert.equal((await call(port, 'POST', '/api/decision/approve', { id: dec.id })).status, 200); opened = app.db.openTrade(); assert.ok(opened); }
    assert.equal((await call(port, 'POST', '/api/forward', { enabled: true })).status, 200); assert.equal((await call(port, 'POST', '/api/halt', { halted: true })).status, 200);
    const bal = app.db.get('balance', 10000), nDec = app.db.allDecisions().length; await app.stop();
    ({ app, port } = await bootApp(p, { DB_PATH: dbf })); assert.equal(app.db.get('forward_auto'), true); assert.equal(app.view().halted, true); assert.equal(app.db.get('balance', 10000), bal); assert.equal(app.db.allDecisions().length, nDec);
    if (opened) assert.equal(app.db.openTrade().id, opened.id, 'open trade survived restart');
    await app.pollOnce(); assert.equal(app.db.allDecisions().length, nDec, 'same candle after restart: no duplicate decision');
    const v = (await call(port, 'GET', '/api/validation')).json; assert.equal(v.forward.auto, true); assert.equal(v.checks.find((k) => k.id === 'db').status === S.F, false, 'db consistent after restart');
    if (fs.statSync(dbf).mode & 0o077) assert.fail('db file permissions too open');
  } finally { await app.stop(); p.close(); }
});

test('validation endpoints: public read access, demo-locked writes, input validated, rate limited, forward toggle persists and is audited, historical run produces honest split result', async () => {
  const p = await provider(), { app, port, dir } = await bootApp(p);
  const locked = await bootApp(p, { PUBLIC_DEMO: '1' });
  try {
    assert.equal((await call(locked.port, 'GET', '/api/validation')).status, 200, 'dashboard data is public');
    assert.equal((await call(locked.port, 'GET', '/reliability')).status, 200);
    for (const [u, b] of [['/api/validation/run', { candles: 2000 }], ['/api/forward', { enabled: true }]]) assert.equal((await call(locked.port, 'POST', u, b)).status, 403, u + ' locked in public demo');
    assert.equal(locked.app.db.get('forward_auto', false), false);
    assert.equal((await call(port, 'POST', '/api/forward', { enabled: true }, { 'Content-Type': 'application/json' })).status, 403, 'CSRF header required');
    for (const b of [{}, { enabled: 'yes' }, { enabled: 1 }, '{bad']) assert.equal((await call(port, 'POST', '/api/forward', b)).status, 400, JSON.stringify(b));
    for (const b of [{}, { candles: 10 }, { candles: 999 }, { candles: 5001 }, { candles: '2000' }, { candles: 2000.5 }]) assert.equal((await call(port, 'POST', '/api/validation/run', b)).status, 400, JSON.stringify(b));
    assert.equal((await call(port, 'POST', '/api/validation/crosscheck', {})).status, 400, 'disabled -> clear error');
    assert.equal((await call(port, 'POST', '/api/forward', { enabled: true })).json.auto, true); assert.ok((await call(port, 'GET', '/api/validation')).json.forward.startedAt); assert.equal((await call(port, 'POST', '/api/forward', { enabled: false })).json.auto, false);
    assert.match(fs.readFileSync(path.join(dir, 'audit.log'), 'utf8'), /forward_on/);
    await app.pollOnce(); const t0 = Date.now(), r = await call(port, 'POST', '/api/validation/run', { candles: 1200 }); assert.equal(r.status, 200, r.body.slice(0, 200));
    const hist = r.json.historical; assert.ok(hist && hist.inSample && hist.outOfSample && hist.caveats.length >= 4); assert.equal(hist.source, 'Twelve Data'); void t0;
    for (const id of ['backtest', 'oos']) assert.ok(Object.values(S).includes(r.json.checks.find((k) => k.id === id).status));
    assert.equal(r.json.checks.find((k) => k.id === 'backtest').status === S.P && hist.inSample.trades < 100, false, 'cannot PASS with fewer than the minimum trades');
    assert.notEqual(r.json.overall.status, S.P, 'historical result alone never yields overall PASSED'); assert.equal((await call(port, 'POST', '/api/validation/run', { candles: 1200 })).status, 429, 'rate limited');
    p.set('err'); const lim = await call(port, 'POST', '/api/validation/run', { candles: 1200 }); assert.ok([429, 502].includes(lim.status));
  } finally { await app.stop(); await locked.app.stop(); p.close(); }
});

test('validation: test report file is read only if well-formed; reliability page is served and has no inline script', async () => {
  const p = await provider(), f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rel-tr-')), 'r.json');
  fs.writeFileSync(f, JSON.stringify({ at: p.now, tests: 12, pass: 12, fail: 0 })); const a = await bootApp(p, { TEST_REPORT_PATH: f });
  try {
    const t = (await call(a.port, 'GET', '/api/validation')).json.checks.find((k) => k.id === 'tests'); assert.ok([S.P, S.I].includes(t.status)); assert.equal(t.metrics.tests, 12);
    fs.writeFileSync(f, '{"at":"x","tests":"y"}'); assert.equal((await call(a.port, 'GET', '/api/validation')).json.checks.find((k) => k.id === 'tests').status, S.N, 'malformed report ignored, not trusted');
    fs.writeFileSync(f, JSON.stringify({ at: p.now, tests: 12, pass: 11, fail: 1 })); assert.equal((await call(a.port, 'GET', '/api/validation')).json.checks.find((k) => k.id === 'tests').status, S.F);
    const page = await call(a.port, 'GET', '/reliability'); assert.equal(page.status, 200); assert.ok(!/<script(?![^>]*src=)[^>]*>/i.test(page.body), 'no inline script (CSP)'); assert.match(page.body, /reliability\.js/);
    assert.equal((await call(a.port, 'GET', '/reliability.js')).status, 200);
    const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'reliability.js'), 'utf8'); assert.ok(/INSUFFICIENT_DATA/.test(js) && /NOT_TESTED/.test(js) && /esc\(/.test(js)); const raw = [...js.matchAll(/\$\{([^}]*)\}/g)].map((x) => x[1]).filter((x) => !/^esc\(/.test(x)); const SAFE = /^(c\.(PASSED|FAILED|INSUFFICIENT_DATA|NOT_TESTED)|extra\?'<div class="d">'\+esc\(extra\)\+'<\/div>':'')$/;
    assert.ok(raw.every((x) => SAFE.test(x)), 'every dynamic value in the page is escaped or a server-side count: ' + raw.filter((x) => !SAFE.test(x)).join(' | '));
  } finally { await a.app.stop(); p.close(); }
});

test('/healthz: liveness probe works with a foreign Host header and HTTPS required; leaks nothing', async () => {
  const p = await provider(), a = await bootApp(p, { REQUIRE_HTTPS: '1', TRUST_PROXY: '1' });
  try { const r = await call(a.port, 'GET', '/healthz'); assert.equal(r.status, 200); assert.deepStrictEqual(r.json, { ok: true }); assert.equal((await call(a.port, 'GET', '/api/health')).status === 200, false, 'plain http is refused when HTTPS is required (detailed health not served)'); } finally { await a.app.stop(); p.close(); }
});

test('hosting: binds loopback locally, 0.0.0.0 on Render/production, honours PORT, and a public bind starts WITHOUT a password but with the public-demo write lock on', async () => {
  const base = { CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:', AUDIT_LOG_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'host-')) };
  assert.equal(createApp({ ...base, PORT: '0' }).cfg.host, '127.0.0.1', 'local development stays on loopback');
  assert.equal(createApp({ ...base, PORT: '10000' }).cfg.port, 10000, 'PORT honoured');
  assert.equal(createApp({ ...base, PORT: '10000', RENDER: 'true' }).cfg.demo, true, 'public bind: no password needed, demo lock on');
  assert.equal(createApp({ ...base, NODE_ENV: 'production' }).cfg.demo, true);
  const r = createApp({ ...base, PORT: '0', RENDER: 'true', RENDER_EXTERNAL_HOSTNAME: 'x.onrender.com' }); assert.equal(r.cfg.host, '0.0.0.0'); assert.equal(r.cfg.demo, true); assert.equal(r.cfg.requireHttps, true); assert.equal(r.cfg.trustProxy, true);
  assert.equal(createApp({ ...base, PORT: '0', RENDER: 'true', REQUIRE_HTTPS: '0', TRUST_PROXY: '0' }).cfg.requireHttps, false, 'explicit setting wins');
  assert.equal(createApp({ ...base, PORT: '0', HOST: '127.0.0.1', RENDER: 'true' }).cfg.host, '127.0.0.1', 'explicit HOST wins');
  await new Promise((ok) => r.server.listen(0, '0.0.0.0', ok)); const port = r.server.address().port;
  try {
    assert.equal(r.server.address().address, '0.0.0.0');
    const h = await call(port, 'GET', '/healthz'); assert.equal(h.status, 200); assert.deepStrictEqual(h.json, { ok: true });
    const hh = await new Promise((ok, bad) => http.get({ host: '127.0.0.1', port, path: '/healthz', headers: { Host: 'x.onrender.com' } }, (res) => { res.resume(); res.on('end', () => ok(res.statusCode)); }).on('error', bad)); assert.equal(hh, 200, 'probe works with the platform host header and no x-forwarded-proto');
    const api = await new Promise((ok, bad) => http.get({ host: '127.0.0.1', port, path: '/api/market', headers: { Host: 'x.onrender.com', 'X-Forwarded-Proto': 'https' } }, (res) => { res.resume(); res.on('end', () => ok(res.statusCode)); }).on('error', bad)); assert.notEqual(api, 401, 'API is public (no login)'); assert.notEqual(api, 302);
    assert.notEqual((await call(port, 'GET', '/api/market')).status, 200, 'plain http without the proxy header is refused, not served');
    const pg = await new Promise((ok, bad) => http.get({ host: '127.0.0.1', port, path: '/', headers: { Host: 'x.onrender.com', 'X-Forwarded-Proto': 'https' } }, (res) => { res.resume(); res.on('end', () => ok(res.statusCode)); }).on('error', bad)); assert.equal(pg, 200, 'dashboard opens immediately, no redirect');
  } finally { await r.stop(); }
});

test('trade diagnostics endpoint: read-only, public GET, serves exactly the trades of the stored historical validation (not re-simulated, not invented)', async () => {
  const p = await provider(), { app, port } = await bootApp(p, { PUBLIC_DEMO: '1' });
  try {
    assert.equal((await call(port, 'GET', '/api/validation/trades')).json.available, false, 'nothing before a validation run');
    assert.equal((await call(port, 'POST', '/api/validation/trades', {})).status, 404, 'no write route exists');
    await app.pollOnce(); app.cfg.demo = false; // run the real handler as the owner would; the guard itself is covered elsewhere
    const run = await call(port, 'POST', '/api/validation/run', { candles: 5000 }); assert.equal(run.status, 200, run.body.slice(0, 200)); app.cfg.demo = true;
    const before = JSON.stringify(app.db.get('validation_hist')), kvBefore = JSON.stringify([app.db.get('settings', null), app.db.get('halted', null), app.db.get('forward_auto', null)]);
    const r = await call(port, 'GET', '/api/validation/trades'), j = r.json; assert.equal(r.status, 200); assert.equal(j.available, true); assert.equal(j.readOnly, true);
    // independent expectation from the SAME candles the mock provider served (closed candles only)
    const E = 1500, all = series(1800, { seed: 3, drift: 0.000002, t0: Date.UTC(2026, 0, 13, 0, 0) - 1500 * 300000 }).slice(0, E), sp = V.splitRun(all, {});
    for (const [name, key, from] of [['in', 'inSample', 0], ['oos', 'outOfSample', sp.cutIndex - 60]]) {
      const exp = bt.run(name === 'in' ? all.slice(0, sp.cutIndex) : all.slice(from)).trades, got = j[key].trades;
      assert.equal(got.length, exp.length, name + ' trade count'); assert.equal(j[key].reconciliation.ok, true, name + ' reconciles with the backtest statistics');
      assert.deepStrictEqual(got.map((t) => [t.entryTime, t.side, t.entryFill, t.exitFill, t.netPnl]), exp.map((t) => [t.entryT, t.side, t.entry, t.exit, t.pnl]), name + ' rows equal the backtester trades');
    }
    assert.ok(j.inSample.trades.length + j.outOfSample.trades.length > 0, 'the series produced trades to inspect');
    const hb = (await call(port, 'GET', '/api/validation')).json.historical; assert.equal(j.inSample.summary.total.trades, hb.inSample.trades); assert.equal(j.outOfSample.summary.total.trades, hb.outOfSample.trades);
    assert.equal(JSON.stringify(app.db.get('validation_hist')), before, 'GET changed nothing'); assert.equal(JSON.stringify([app.db.get('settings', null), app.db.get('halted', null), app.db.get('forward_auto', null)]), kvBefore);
    assert.ok(!r.body.includes('KEY123456'), 'no secret in the response');
    const h = app.db.get('validation_hist'); for (const k of ['inSample', 'outOfSample']) h.split[k].trades = h.split[k].trades.map(({ detail, ...t }) => t); app.db.set('validation_hist', h);
    assert.equal((await call(port, 'GET', '/api/validation/trades')).json.reason, 'old', 'results stored before this feature are reported honestly, never reconstructed');
  } finally { await app.stop(); p.close(); }
});
