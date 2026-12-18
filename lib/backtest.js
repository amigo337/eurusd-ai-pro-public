'use strict';
// Candle-by-candle replay. A decision at the CLOSE of candle i may only use candles[0..i]; the order fills at the OPEN of candle i+1.
const { decide, DEFAULTS } = require('./analysis');
const { size, entryFill, exitOnCandle, result, stats } = require('./sim');
const { PIP } = require('./indicators');

function validate(cs) {
  if (!Array.isArray(cs) || cs.length < 150) throw new Error('נדרשים לפחות 150 נרות');
  for (let i = 0; i < cs.length; i++) { const c = cs[i]; if (![c.o, c.h, c.l, c.c].every((x) => Number.isFinite(x) && x > 0.5 && x < 2) || c.h < c.l || !Number.isFinite(Date.parse(c.t))) throw new Error(`נר לא תקין במיקום ${i}`); if (i && Date.parse(c.t) <= Date.parse(cs[i - 1].t)) throw new Error('הנרות אינם בסדר זמן עולה'); }
}
// READ-ONLY bookkeeping for the diagnostics view. Derived AFTER the fill from numbers the simulator already produced; it never feeds back into any decision or P&L.
function tradeDetail(pos, c, ex, r, s) {
  const k = pos.side === 'BUY' ? 1 : -1, pipVal = pos.units * PIP, exitMid = ex.reason === 'SL (gap)' ? c.o : ex.reason === 'SL' ? pos.sl : pos.tp;
  const grossPips = k * (exitMid - pos.mid) / PIP, slipPips = s.slipPips * (ex.reason.startsWith('SL') ? 2 : 1), grossPnl = grossPips * pipVal;
  return { entryMid: pos.mid, exitMid, slPips: Math.abs(pos.mid - pos.sl) / PIP, tpPips: Math.abs(pos.tp - pos.mid) / PIP, units: pos.units, riskUsd: pos.riskUsd, spreadPips: s.spreadPips, slipPips, commission: r.commission, grossPips, grossPnl, costsUsd: grossPnl - r.pnl };
}
function run(candles, settings = {}, opts = {}) {
  validate(candles); const s = { ...DEFAULTS, ...settings }, WARM = 60, WIN = 250;
  let bal = s.startBalance, pos = null, trades = [], day = null, dayBal = bal, skipped = { risk: 0, wait: 0 };
  for (let i = WARM; i < candles.length; i++) {
    const c = candles[i], d = c.t.slice(0, 10); if (d !== day) { day = d; dayBal = bal; }
    if (pos && i >= pos.entryIndex) {
      const ex = exitOnCandle(pos, c, s);
      if (ex) { const r = result(pos, ex.price, s); bal += r.pnl; trades.push({ side: pos.side, entryT: candles[pos.entryIndex].t, exitT: c.t, entry: pos.entry, exit: ex.price, reason: ex.reason, pnl: r.pnl, rMult: r.rMult, closedAt: Date.parse(c.t) + 300000, detail: tradeDetail(pos, c, ex, r, s) }); pos = null; }
    }
    if (pos || i >= candles.length - 1) continue;
    const dl = Math.max(0, (dayBal - bal) / dayBal * 100);
    const view = candles.slice(Math.max(0, i + 1 - WIN), i + 1); if (opts.probe) opts.probe(i, view);
    const dec = decide({ c: view, now: Date.parse(c.t) + 300000, settings: s, events: [], calendarFresh: false, skipFresh: true, account: { halted: false, openPos: false, dailyLossPct: dl } });
    if (dec.action === 'WAIT') { if (dec.rejectedProposal) skipped.risk++; else skipped.wait++; continue; }
    const p = dec.proposal, mid = candles[i + 1].o, k = p.side === 'BUY' ? 1 : -1, sz = size(bal, s.riskPct, p.slPips);
    pos = { side: p.side, entry: entryFill(p.side, mid, s), sl: mid - k * Math.abs(p.entry - p.sl), tp: mid + k * Math.abs(p.tp - p.entry), units: sz.units, riskUsd: sz.riskUsd, entryIndex: i + 1, mid };
  }
  const st = stats(trades, s.startBalance); let eq = s.startBalance; const curve = trades.map((t) => (eq += t.pnl)); const step = Math.max(1, Math.ceil(curve.length / 200));
  return { period: { from: candles[0].t, to: candles[candles.length - 1].t, candles: candles.length }, settings: s, stats: st, openAtEnd: !!pos, skipped, equityCurve: curve.filter((_, i) => i % step === 0), trades: trades.slice(-200),
    caveats: ['הנתונים ההיסטוריים הם אלה שסופקו. אין אימות של איכותם.', 'ספרד והחלקה קבועים ומוערכים, לא ספרד היסטורי אמיתי.', 'אין פילטר חדשות בבדיקה (אין נתוני לוח היסטוריים).', 'תוצאה היסטורית אינה אומרת דבר על רווחיות עתידית. אין כאן הוכחת רווחיות.', 'נר שבו גם הסטופ וגם הטייק נוגעים נחשב כסטופ.'] };
}
module.exports = { run, validate };
