'use strict';
// Trade diagnostics: READ-ONLY view of the backtester's own trades. Data below is SYNTHETIC (deterministic random walk) and says nothing about real markets.
const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto'), fs = require('fs'), path = require('path');
const bt = require('../lib/backtest');
const V = require('../lib/validation');
const D = require('../lib/diagnostics');
const { DEFAULTS } = require('../lib/analysis');
const { PIP } = require('../lib/indicators');

function gen(n) {
  let seed = 12345; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const g = () => { let u = 0; while (!u) u = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()); };
  let px = 1.1, t = Date.UTC(2026, 10, 2, 0, 0); const out = [];
  while (out.length < n) {
    const d = new Date(t); t += 300000; const w = d.getUTCDay(); if (w === 6 || w === 0 || (w === 5 && d.getUTCHours() >= 21)) continue;
    const o = px, c = o + g() * 2 * PIP, h = Math.max(o, c) + Math.abs(g()) * 0.8 * PIP, l = Math.min(o, c) - Math.abs(g()) * 0.8 * PIP;
    out.push({ t: d.toISOString().slice(0, 19).replace('T', ' ') + 'Z', o, h, l, c }); px = c;
  }
  return out;
}
const CS = gen(5000), sig = (r) => crypto.createHash('sha256').update(JSON.stringify(r.trades.map((t) => [t.side, t.entryT, t.exitT, t.entry, t.exit, t.reason, t.pnl, t.rMult]))).digest('hex').slice(0, 16);

test('strategy untouched: backtest output is identical to the fingerprint captured BEFORE the diagnostics were added', () => {
  const a = bt.run(CS.slice(0, 3500)), b = bt.run(CS.slice(3500 - 60));
  assert.deepStrictEqual({ n: a.stats.trades, net: +a.stats.net.toFixed(6), sig: sig(a) }, { n: 80, net: -2513.48509, sig: '24b4dd504642a6a5' });
  assert.deepStrictEqual({ n: b.stats.trades, net: +b.stats.net.toFixed(6), sig: sig(b) }, { n: 33, net: -1116.33701, sig: 'bab26440af561677' });
});

test('declared criteria and defaults are unchanged (no threshold or parameter was touched)', () => {
  assert.deepStrictEqual({ ...V.CRITERIA }, { minTradesBacktest: 100, minTradesOOS: 30, minTradesForward: 30, minForwardDays: 14, minDecisionsForAgentCheck: 20, minProfitFactor: 1.2, maxDrawdownPct: 20, minExpectancy: 0, oosMinPFRatio: 0.5, maxFreshnessSec: 600, maxLossR: 1.5, balanceTolerance: 0.01, crosscheckTolerancePct: 0.6, maxErrors24h: 10, testReportMaxAgeDays: 7 });
  assert.deepStrictEqual(DEFAULTS, { spreadPips: 0.8, slipPips: 0.2, riskPct: 1, dailyLossPct: 3, minRR: 1.5, minStopPips: 4, maxStopPips: 25, commissionPerLot: 0, startBalance: 10000 });
  assert.equal(V.splitRun.toString().includes('ratio = 0.7'), true, 'chronological 70/30 split unchanged');
});

test('every trade is recomputed independently from the candles: prices, stop size and cost identity gross - spread - slippage - commission = net', () => {
  for (const commissionPerLot of [0, 3.5]) {
    const s = { ...DEFAULTS, commissionPerLot }, r = bt.run(CS.slice(0, 3500), s); assert.ok(r.trades.length > 20);
    const idx = new Map(CS.map((c, i) => [c.t, i]));
    for (const t of r.trades) {
      const d = t.detail, k = t.side === 'BUY' ? 1 : -1, ei = idx.get(t.entryT), xi = idx.get(t.exitT), xc = CS[xi];
      assert.ok(ei !== undefined && xi >= ei);
      assert.ok(Math.abs(d.entryMid - CS[ei].o) < 1e-12, 'entry mid is the next candle open');
      assert.ok(Math.abs(t.entry - (d.entryMid + k * (s.spreadPips / 2 + s.slipPips) * PIP)) < 1e-12, 'entry fill = mid + half spread + slippage (against us)');
      if (t.reason === 'TP') assert.ok(Math.abs(d.exitMid - (d.entryMid + k * d.tpPips * PIP)) < 1e-12);
      else if (t.reason === 'SL') assert.ok(Math.abs(d.exitMid - (d.entryMid - k * d.slPips * PIP)) < 1e-12);
      else assert.ok(Math.abs(d.exitMid - xc.o) < 1e-12, 'gap exit at the candle open');
      assert.ok(d.slPips >= s.minStopPips - 1e-9 && d.slPips <= s.maxStopPips + 1e-9, 'stop size inside the declared risk limits');
      assert.ok(Math.abs(d.tpPips / d.slPips - 1.6) < 0.08, 'take profit is 1.6x the stop (declared; prices are rounded to 5 decimals)');
      const pipVal = d.units * PIP, slip = s.slipPips * (t.reason.startsWith('SL') ? 2 : 1);
      assert.ok(Math.abs(d.grossPnl - d.grossPips * pipVal) < 1e-9);
      assert.ok(Math.abs(d.grossPnl - s.spreadPips * pipVal - slip * pipVal - d.commission - t.pnl) < 1e-7, 'cost identity');
      assert.ok(Math.abs(d.costsUsd - (s.spreadPips + slip) * pipVal - d.commission) < 1e-7);
      assert.ok(Math.abs(d.commission - d.units / 1e5 * commissionPerLot * 2) < 1e-9);
    }
  }
});

test('diagnostics rows and summaries tie out to the backtester statistics; by-hour and by-side partition the same trades', () => {
  const r = bt.run(CS.slice(0, 3500)), rs = D.rows(r.trades), sm = D.summarize(rs), rec = D.reconcile(rs, r.stats, false);
  assert.equal(rec.ok, true); assert.equal(rec.tradesInList, r.stats.trades); assert.ok(rec.maxRowError < 1e-6);
  assert.ok(Math.abs(sm.total.netPnl - r.stats.net) < 1e-6); assert.equal(sm.total.wins, r.stats.wins); assert.ok(Math.abs(sm.total.profitFactor - r.stats.profitFactor) < 1e-9);
  const sum = (xs, f) => xs.reduce((a, x) => a + f(x), 0);
  for (const grp of [sm.bySide, sm.byHour, sm.byReason]) { assert.equal(sum(grp, (x) => x.trades), rs.length); assert.ok(Math.abs(sum(grp, (x) => x.netPnl) - r.stats.net) < 1e-6); assert.ok(Math.abs(sum(grp, (x) => x.costsUsd) - sm.total.costsUsd) < 1e-6); }
  for (const x of sm.byHour) assert.ok(x.hourUtc >= 0 && x.hourUtc <= 23);
  for (const x of rs) assert.equal(x.hourUtc, new Date(Date.parse(x.entryTime)).getUTCHours(), 'hour bucket is the ENTRY hour (UTC)'); assert.ok(rs.some((x) => new Date(Date.parse(x.exitTime)).getUTCHours() !== x.hourUtc), 'test data includes trades whose exit hour differs');
  assert.ok(sm.total.grossPnl > sm.total.netPnl, 'costs reduce the result'); assert.ok(sm.total.costsUsd > 0);
  const bad = D.reconcile(rs.slice(1), r.stats, false); assert.equal(bad.ok, false, 'a missing trade is detected');
  assert.equal(D.reconcile(rs, r.stats, true).checked, false);
});

test('report(): honest when nothing/old data exists; real data passes through unchanged and is flagged read-only', () => {
  assert.equal(D.report(null).available, false); assert.equal(D.report({ split: { inSample: { trades: [] }, outOfSample: { trades: [{ side: 'BUY' }] } } }).reason, 'old');
  const split = V.splitRun(CS, {}), rep = D.report({ at: 1, source: 'Twelve Data', candles: CS.length, split });
  assert.equal(rep.available, true); assert.equal(rep.readOnly, true); assert.equal(rep.inSample.reconciliation.ok, true); assert.equal(rep.outOfSample.reconciliation.ok, true);
  assert.equal(rep.inSample.trades.length, split.inSample.stats.trades); assert.equal(rep.outOfSample.trades.length, split.outOfSample.stats.trades);
  assert.deepStrictEqual(rep.outOfSample.trades.map((t) => [t.side, t.entryFill, t.exitFill, t.netPnl]), bt.run(CS.slice(split.cutIndex - 60)).trades.map((t) => [t.side, t.entry, t.exit, t.pnl]), 'out-of-sample rows are exactly the backtester trades');
  for (const k of ['entryTime', 'side', 'entryFill', 'exitFill', 'reason', 'grossPnl', 'netPnl', 'costsUsd', 'slPips', 'spreadPips', 'slipPips', 'commissionUsd']) assert.ok(k in rep.inSample.trades[0], k);
});

test('read-only by construction: the diagnostics module has no I/O, network, database writes or settings access; the page only GETs', () => {
  const root = path.join(__dirname, '..'), src = fs.readFileSync(path.join(root, 'lib/diagnostics.js'), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(src, /require\((?!['"]\.\/indicators['"])/, 'only the pip constant is imported');
  assert.doesNotMatch(src, /fetch\(|http|fs\.|\bdb\b|kvSet|writeFile|appendFile|\.run\(|settings|process\.|Date\.now/, 'no I/O, network, writes or clock');
  const js = fs.readFileSync(path.join(root, 'public/diagnostics.js'), 'utf8'); assert.doesNotMatch(js, /method\s*:|POST|localStorage|innerHTML|eval\(/); assert.match(js, /\/api\/validation\/trades/);
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8'); assert.match(server, /method === 'GET' && url === '\/api\/validation\/trades'/); assert.doesNotMatch(server, /method === 'POST' && url === '\/api\/validation\/trades'/);
});
