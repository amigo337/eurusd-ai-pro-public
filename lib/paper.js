'use strict';
// Server-side paper-trading engine (simulation only: there is no broker code anywhere in this project).
const { size, entryFill, exitOnCandle, result, stats } = require('./sim');
const { PIP } = require('./indicators');
const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);
const bucket = (ms) => new Date(Math.floor(ms / 300000) * 300000).toISOString();

function createPaper(db, getSettings) {
  const start = () => db.get('start_balance', getSettings().startBalance), balance = () => db.get('balance', start());
  function account(now = Date.now()) {
    const b = balance(); let d = db.get('day_start');
    if (!d || d.day !== dayKey(now)) { d = { day: dayKey(now), bal: b }; db.set('day_start', d); }
    return { balance: b, startBalance: start(), dailyLossPct: Math.max(0, (d.bal - b) / d.bal * 100), openPos: !!db.openTrade() };
  }
  function finish(tr, pos, price, reason, now, s) {
    const r = result(pos, price, s); db.set('balance', balance() + r.pnl);
    db.closeTrade(tr.id, { exit: price, at: now, reason, pnl: r.pnl, rMult: r.rMult, costs: r.costsUsd });
    return { id: tr.id, side: tr.side, reason, pnl: r.pnl, rMult: r.rMult, exit: price };
  }
  const posOf = (t) => ({ side: t.side, entry: t.entry, sl: t.sl, tp: t.tp, units: t.units, riskUsd: t.risk_usd });
  return {
    account,
    open(dec, { price, now, halted, src = 'feed' }) {
      const s = getSettings(), E = (error) => ({ ok: false, error });
      if (halted) return E('עצירת חירום פעילה: עסקאות חסומות');
      if (!dec || dec.status !== 'pending' || !dec.proposal) return E('ההחלטה אינה ממתינה לאישור (אולי פגה או כבר טופלה)');
      if (now - Date.parse(dec.ts) > 10 * 60e3) return E('ההחלטה ישנה מ-10 דקות ופגה');
      if (!Number.isFinite(price)) return E('אין מחיר שוק שמיש');
      const a = account(now); if (a.openPos) return E('כפילות: כבר קיימת עסקת סימולציה פתוחה');
      if (a.dailyLossPct >= s.dailyLossPct) return E('הגעת למגבלת הפסד יומי');
      const p = dec.proposal;
      if (Math.abs(price - dec.price) > 0.5 * p.slPips * PIP) return E('המחיר זז יותר מחצי סטופ מאז ההחלטה. המתן לניתוח חדש');
      const d = p.side === 'BUY' ? 1 : -1, slD = Math.abs(p.entry - p.sl), tpD = Math.abs(p.tp - p.entry), sz = size(a.balance, s.riskPct, p.slPips);
      const t = { decision_id: dec.id, side: p.side, entry: entryFill(p.side, price, s), sl: price - d * slD, tp: price + d * tpD, units: sz.units, risk_usd: sz.riskUsd, sl_pips: p.slPips, opened_at: now, entry_candle: bucket(now), src };
      t.id = db.insertTrade(t); return { ok: true, trade: t };
    },
    // Closed candles after the entry candle are checked (SL assumed before TP in the same candle); the live price is also checked.
    update({ closed, lastPrice, now }) {
      const tr = db.openTrade(), out = []; if (!tr) return out; const s = getSettings(), pos = posOf(tr);
      for (const c of closed || []) {
        if (c.t <= tr.entry_candle || c.t <= tr.last_eval) continue;
        const ex = exitOnCandle(pos, c, s); if (ex) { out.push(finish(tr, pos, ex.price, `${ex.reason} (נר ${c.t.slice(11, 16)})`, now, s)); return out; }
        db.setLastEval(tr.id, c.t);
      }
      if (Number.isFinite(lastPrice)) { const ex = exitOnCandle(pos, { o: tr.entry, h: lastPrice, l: lastPrice }, s); if (ex) out.push(finish(tr, pos, ex.price, `${ex.reason} (מחיר חי)`, now, s)); }
      return out;
    },
    closeManual({ price, now }) {
      const tr = db.openTrade(); if (!tr) return { ok: false, error: 'אין עסקה פתוחה' }; if (!Number.isFinite(price)) return { ok: false, error: 'אין מחיר שוק שמיש' };
      const s = getSettings(), d = tr.side === 'BUY' ? 1 : -1; return { ok: true, closed: finish(tr, posOf(tr), price - d * (s.spreadPips / 2) * PIP, 'ידני', now, s) };
    },
    reset() { db.resetTrades(); db.set('balance', getSettings().startBalance); db.set('start_balance', getSettings().startBalance); db.set('day_start', { day: dayKey(Date.now()), bal: getSettings().startBalance }); },
    view(now = Date.now()) {
      const cl = db.closedTrades().map((t) => ({ pnl: t.pnl, rMult: t.r_mult, closedAt: t.closed_at }));
      return { account: account(now), open: db.openTrade(), stats: stats(cl, start()), recent: db.trades(30) };
    },
  };
}
module.exports = { createPaper };
