'use strict';
const { decide } = require('./analysis');
const MIN5 = 300000;

function createEngine({ db, paper, getSettings, notify, isHalted }) {
  let lastStatus = null;
  const money = (x) => `${x >= 0 ? '+' : ''}${x.toFixed(2)}$`;
  function onMarket(candles, now) {
    const closed = candles.filter((c) => Date.parse(c.t) + MIN5 <= now), lastPrice = candles.length ? candles[candles.length - 1].c : null;
    if (closed.length) db.upsertCandles(closed);
    for (const e of paper.update({ closed, lastPrice, now })) notify('trade_close', `עסקה #${e.id} נסגרה: ${e.reason}`, `${e.side} · ${money(e.pnl)} · ${e.rMult.toFixed(2)}R`);
    for (const ev of db.events(now, now + 30 * 60e3)) if (!ev.notified) { db.markEventNotified(ev.id); notify('news_approaching', `אירוע כלכלי קרוב: ${ev.title}`, `השפעה: ${ev.impact}. בעוד ${Math.round((ev.ts - now) / 60e3)} דקות.`); }
    if (closed.length < 60) return null;
    const last = closed[closed.length - 1]; if (db.decisionByCandle(last.t)) return null;
    const lastEntry = db.lastEventEntry(), a = paper.account(now);
    const d = decide({ c: closed.slice(-250), now, settings: getSettings(), events: db.events(now - 3600e3, now + 24 * 3600e3), calendarFresh: !!lastEntry && now - lastEntry < 7 * 864e5, account: { halted: isHalted(), openPos: a.openPos, dailyLossPct: a.dailyLossPct } });
    d.id = 'd' + Math.floor(Date.parse(d.candleTime) / 1000);
    const status = d.action === 'WAIT' ? 'wait' : 'pending'; db.expirePending(d.id); db.insertDecision(d, status);
    notify('analysis_complete', 'כל הסוכנים סיימו לנתח', `נר ${d.candleTime.slice(11, 16)} UTC · החלטה: ${d.action}`);
    if (status === 'pending') notify('opportunity', `הזדמנות ${d.action} (ממתינה לאישור שלך)`, `כניסה ~${d.proposal.entry} · SL ${d.proposal.sl} · TP ${d.proposal.tp} · ציון ${d.confidence}`);
    if (status === 'pending' && db.get('forward_auto', false) === true && !isHalted()) { // PAPER ONLY: forward-test mode opens simulated trades the risk manager approved
      const r = approve(d.id, { price: lastPrice, now, src: 'auto' }); if (!r.ok) db.logError('forward', r.error);
    } else if (d.rejectedProposal) notify('risk_rejection', 'מנהל הסיכונים דחה עסקה', d.rejectionReasons.join(' | '));
    return d;
  }
  function onStatus(status, err) { if (status === lastStatus) return; const prev = lastStatus; lastStatus = status; if (prev && (status === 'error' || status === 'stale')) notify('provider_down', 'נתוני שוק לא זמינים', err || status); }
  function approve(id, { price, now, src = 'feed' }) {
    const dec = db.decision(id); if (!dec) return { ok: false, error: 'החלטה לא נמצאה' };
    const latest = db.latestDecision(); if (!latest || latest.id !== id) return { ok: false, error: 'ההחלטה אינה העדכנית ביותר ופגה' };
    const r = paper.open(dec, { price, now, halted: isHalted(), src }); if (!r.ok) return r;
    db.setDecisionStatus(id, 'approved'); notify('trade_open', `עסקת סימולציה #${r.trade.id} נפתחה: ${r.trade.side}`, `כניסה ${r.trade.entry.toFixed(5)} · SL ${r.trade.sl.toFixed(5)} · TP ${r.trade.tp.toFixed(5)}`); return r;
  }
  function reject(id) { const dec = db.decision(id); if (!dec || dec.status !== 'pending') return { ok: false, error: 'ההחלטה אינה ממתינה' }; db.setDecisionStatus(id, 'rejected'); notify('trade_rejected', 'דחית את ההצעה', `החלטה ${dec.action}`); return { ok: true }; }
  return { onMarket, onStatus, approve, reject };
}
module.exports = { createEngine };
