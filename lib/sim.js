'use strict';
// Shared simulation math (used by BOTH live paper trading and the backtester).
// Candle prices are treated as MID prices. Costs: half-spread each side, slippage on entry and on stop exits, optional commission.
const { PIP } = require('./indicators');
const size = (balance, riskPct, slPips) => { const riskUsd = balance * riskPct / 100, pipVal = riskUsd / slPips; return { riskUsd, pipVal, units: pipVal / PIP }; };
const entryFill = (side, mid, s) => mid + (side === 'BUY' ? 1 : -1) * (s.spreadPips / 2 + s.slipPips) * PIP;
// Returns {price, reason} or null. If SL and TP are both inside one candle, SL is assumed first (conservative).
function exitOnCandle(pos, c, s) {
  const B = pos.side === 'BUY', h = (s.spreadPips / 2) * PIP, sp = s.slipPips * PIP;
  if (B) {
    if (c.o <= pos.sl) return { price: c.o - h - sp, reason: 'SL (gap)' };
    if (c.l <= pos.sl) return { price: pos.sl - h - sp, reason: 'SL' };
    if (c.h >= pos.tp) return { price: pos.tp - h, reason: 'TP' };
  } else {
    if (c.o >= pos.sl) return { price: c.o + h + sp, reason: 'SL (gap)' };
    if (c.h >= pos.sl) return { price: pos.sl + h + sp, reason: 'SL' };
    if (c.l <= pos.tp) return { price: pos.tp + h, reason: 'TP' };
  }
  return null;
}
function result(pos, exitPrice, s) {
  const pnlPips = (pos.side === 'BUY' ? exitPrice - pos.entry : pos.entry - exitPrice) / PIP, pipVal = pos.units * PIP;
  const commission = pos.units / 1e5 * (s.commissionPerLot || 0) * 2, gross = pnlPips * pipVal, pnl = gross - commission;
  return { pnl, pnlPips, commission, costsUsd: commission + s.spreadPips * pipVal, rMult: pos.riskUsd ? pnl / pos.riskUsd : 0 };
}
function stats(trades, start) { // trades: closed, oldest first, each {pnl, rMult, closedAt}
  const n = trades.length, w = trades.filter((t) => t.pnl > 0), gp = w.reduce((a, t) => a + t.pnl, 0), gl = -trades.filter((t) => t.pnl <= 0).reduce((a, t) => a + t.pnl, 0);
  let eq = start, pk = start, dd = 0; for (const t of trades) { eq += t.pnl; pk = Math.max(pk, eq); dd = Math.max(dd, (pk - eq) / pk * 100); }
  const by = (keyFn) => { const m = {}; for (const t of trades) { const k = keyFn(new Date(t.closedAt)); m[k] = (m[k] || 0) + t.pnl; } return m; };
  const isoWeek = (d) => { const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day); const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1)); return `${t.getUTCFullYear()}-W${String(Math.ceil(((t - y) / 864e5 + 1) / 7)).padStart(2, '0')}`; };
  return { trades: n, wins: w.length, winRate: n ? w.length / n : null, profitFactor: gl > 0 ? gp / gl : null, grossProfit: gp, grossLoss: gl, expectancy: n ? (gp - gl) / n : null, avgR: n ? trades.reduce((a, t) => a + t.rMult, 0) / n : null, avgWin: w.length ? gp / w.length : null, avgLoss: n - w.length ? gl / (n - w.length) : null, maxDrawdownPct: dd, net: eq - start, totalReturnPct: start ? (eq - start) / start * 100 : null, avgWinR: w.length ? w.reduce((a, t) => a + t.rMult, 0) / w.length : null, avgLossR: n - w.length ? trades.filter((t) => t.pnl <= 0).reduce((a, t) => a + t.rMult, 0) / (n - w.length) : null, balance: eq, daily: by((d) => d.toISOString().slice(0, 10)), weekly: by(isoWeek) };
}
module.exports = { size, entryFill, exitOnCandle, result, stats };
