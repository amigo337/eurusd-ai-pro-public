'use strict';
// READ-ONLY trade diagnostics for the historical validation. Pure functions: no I/O, no network, no database writes, no settings.
// Input is the trade list that the backtester itself produced (stored with the validation result). Nothing is re-simulated or invented here.
// This is DESCRIPTION, not tuning: nothing in this module can change the strategy, its parameters, the success criteria or the sample split.
const { PIP } = require('./indicators');

const REASON = { 'SL': 'Stop Loss', 'SL (gap)': 'Stop Loss (פער מחיר)', 'TP': 'Take Profit' };
const r2 = (x, d = 2) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);

function rows(trades) {
  return trades.map((t, i) => {
    const d = t.detail, pipVal = d.units * PIP, spreadUsd = d.spreadPips * pipVal, slipUsd = d.slipPips * pipVal;
    return {
      n: i + 1, entryTime: t.entryT, exitTime: t.exitT, hourUtc: new Date(Date.parse(t.entryT)).getUTCHours(), side: t.side,
      entryFill: t.entry, exitFill: t.exit, entryMid: d.entryMid, exitMid: d.exitMid,
      reason: REASON[t.reason] || t.reason, reasonCode: t.reason.startsWith('SL') ? 'SL' : t.reason,
      grossPnl: d.grossPnl, netPnl: t.pnl, costsUsd: d.costsUsd, spreadUsd, slipUsd, commissionUsd: d.commission,
      grossPips: d.grossPips, netPips: t.pnl / pipVal, slPips: d.slPips, tpPips: d.tpPips,
      spreadPips: d.spreadPips, slipPips: d.slipPips, riskUsd: d.riskUsd, rMult: t.rMult, grossR: d.riskUsd ? d.grossPnl / d.riskUsd : 0,
    };
  });
}

function agg(rs) {
  const n = rs.length, sum = (f) => rs.reduce((a, x) => a + f(x), 0), wins = rs.filter((x) => x.netPnl > 0), gp = wins.reduce((a, x) => a + x.netPnl, 0), gl = -rs.filter((x) => x.netPnl <= 0).reduce((a, x) => a + x.netPnl, 0);
  return {
    trades: n, wins: wins.length, winRate: n ? wins.length / n : null, profitFactor: gl > 0 ? gp / gl : null,
    grossPnl: sum((x) => x.grossPnl), costsUsd: sum((x) => x.costsUsd), spreadUsd: sum((x) => x.spreadUsd), slipUsd: sum((x) => x.slipUsd), commissionUsd: sum((x) => x.commissionUsd), netPnl: sum((x) => x.netPnl),
    expectancyGross: n ? sum((x) => x.grossPnl) / n : null, expectancyNet: n ? sum((x) => x.netPnl) / n : null,
    avgR: n ? sum((x) => x.rMult) / n : null, avgGrossR: n ? sum((x) => x.grossR) / n : null, avgCostR: n ? sum((x) => x.grossR - x.rMult) / n : null,
    avgSlPips: n ? sum((x) => x.slPips) / n : null,
  };
}
function groupBy(rs, key) { const m = new Map(); for (const x of rs) { const k = key(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return m; }

function summarize(rs) {
  const byHour = [...groupBy(rs, (x) => x.hourUtc)].sort((a, b) => a[0] - b[0]).map(([h, g]) => ({ hourUtc: h, ...agg(g) }));
  const bySide = ['BUY', 'SELL'].map((s) => ({ side: s, ...agg(rs.filter((x) => x.side === s)) }));
  const byReason = ['TP', 'SL'].map((c) => ({ reasonCode: c, ...agg(rs.filter((x) => x.reasonCode === c)) }));
  return { total: agg(rs), bySide, byHour, byReason };
}

// Every number shown must tie back to the backtester's own statistics, and each trade must satisfy gross - spread - slippage - commission = net.
function reconcile(rs, stats, truncated) {
  let maxRowError = 0; for (const x of rs) maxRowError = Math.max(maxRowError, Math.abs(x.grossPnl - x.spreadUsd - x.slipUsd - x.commissionUsd - x.netPnl));
  const sumNet = rs.reduce((a, x) => a + x.netPnl, 0), ok = !truncated && rs.length === stats.trades && Math.abs(sumNet - stats.net) < 1e-6 * Math.max(1, Math.abs(stats.net)) + 1e-6 && maxRowError < 1e-6;
  return { checked: !truncated, ok, tradesInList: rs.length, tradesInStats: stats.trades, sumNet, statsNet: stats.net, maxRowError };
}

function sample(part) {
  const rs = rows(part.trades), s = summarize(rs);
  return { period: part.period, truncated: Boolean(part.tradesTruncated), reconciliation: reconcile(rs, part.stats, part.tradesTruncated), summary: s, trades: rs };
}

function report(hist) {
  if (!hist || !hist.split) return { available: false, reason: 'none', message: 'עדיין לא הורץ אימות היסטורי. המנהל מריץ אותו בעמוד האמינות.' };
  const sp = hist.split;
  if (!Array.isArray(sp.inSample.trades) || !Array.isArray(sp.outOfSample.trades) || [...sp.inSample.trades, ...sp.outOfSample.trades].some((t) => !t.detail)) return { available: false, reason: 'old', message: 'האימות ההיסטורי האחרון נשמר לפני שנוספה רשימת העסקאות. יש להריץ אימות היסטורי מחדש (מנהל).' };
  return {
    available: true, readOnly: true, at: hist.at, source: hist.source, candles: hist.candles, cutTime: sp.cutTime,
    inSample: sample(sp.inSample), outOfSample: sample(sp.outOfSample),
    notes: ['נתונים אלה נלקחו מרשימת העסקאות ששמרה הבדיקה ההיסטורית עצמה. שום דבר לא הורץ מחדש ולא הומצא.', 'הכלי מתאר בלבד. הוא אינו משנה אסטרטגיה, פרמטרים, ספי הצלחה או את חלוקת המדגמים.', 'המדגם החיצוני אינו מיועד לכוונון: שינוי כלשהו בעקבותיו הופך אותו למדגם פנימי.', 'פילוח לפי שעה מבוסס על מעט עסקאות בכל שעה, ולכן הוא רעש סטטיסטי ואינו הוכחה לכלום.'],
  };
}
module.exports = { rows, summarize, reconcile, report };
