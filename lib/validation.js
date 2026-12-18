'use strict';
// Reliability & validation. Every figure is computed from stored real data or from test runs; nothing is estimated or invented.
// Statuses: PASSED | FAILED | INSUFFICIENT_DATA | NOT_TESTED.
// PASSED means "the pre-declared acceptance criteria below were met on THAT sample". It is never a statement of profitability or future reliability.
const bt = require('./backtest');
const { stats, size } = require('./sim');
const { PIP } = require('./indicators');

// Acceptance criteria. Declared BEFORE any results are seen; do not tune them to make a result pass.
const CRITERIA = Object.freeze({
  minTradesBacktest: 100, minTradesOOS: 30, minTradesForward: 30, minForwardDays: 14, minDecisionsForAgentCheck: 20,
  minProfitFactor: 1.2, maxDrawdownPct: 20, minExpectancy: 0, oosMinPFRatio: 0.5, // OOS PF must be at least 50% of in-sample PF (and itself >= minProfitFactor)
  maxFreshnessSec: 600, maxLossR: 1.5, balanceTolerance: 0.01, crosscheckTolerancePct: 0.6, maxErrors24h: 10, testReportMaxAgeDays: 7,
});
const S = { P: 'PASSED', F: 'FAILED', I: 'INSUFFICIENT_DATA', N: 'NOT_TESTED' };
const chk = (id, title, status, detail, metrics) => ({ id, title, status, detail, metrics: metrics || null });
const num = (x) => (Number.isFinite(x) ? x : null);
const brief = (s) => (s ? { trades: s.trades, winRate: num(s.winRate), profitFactor: num(s.profitFactor), maxDrawdownPct: num(s.maxDrawdownPct), net: num(s.net), totalReturnPct: num(s.totalReturnPct), expectancy: num(s.expectancy), avgR: num(s.avgR) } : null);

// Judge one performance sample against the criteria.
function judge(st, minTrades, label) {
  if (!st || st.trades < minTrades) return chk(label, '', S.I, `${st ? st.trades : 0} עסקאות מתוך ${minTrades} הנדרשות. אי אפשר להסיק מסקנה`, brief(st));
  const fails = [];
  if (!(st.profitFactor !== null && st.profitFactor >= CRITERIA.minProfitFactor)) fails.push(`פרופיט פקטור ${st.profitFactor === null ? 'n/a' : st.profitFactor.toFixed(2)} < ${CRITERIA.minProfitFactor}`);
  if (st.maxDrawdownPct > CRITERIA.maxDrawdownPct) fails.push(`ירידה מקסימלית ${st.maxDrawdownPct.toFixed(1)}% > ${CRITERIA.maxDrawdownPct}%`);
  if (!(st.expectancy > CRITERIA.minExpectancy)) fails.push(`תוחלת ${st.expectancy === null ? 'n/a' : st.expectancy.toFixed(2)}$ אינה חיובית`);
  return chk(label, '', fails.length ? S.F : S.P, fails.length ? fails.join('; ') : `עמד בקריטריונים המוצהרים על המדגם הזה (PF≥${CRITERIA.minProfitFactor}, DD≤${CRITERIA.maxDrawdownPct}%, תוחלת>0). זה אינו אישור לרווחיות עתידית`, brief(st));
}

// Chronological in-sample / out-of-sample split. The strategy has no fitted parameters, so nothing is optimized on either part;
// the split still tests whether results hold on a later, separate period. OOS candles keep 60 candles of prior context for indicators only (no trades there).
function splitRun(candles, settings, ratio = 0.7) {
  const WARM = 60, cut = Math.floor(candles.length * ratio);
  if (cut < 150 + 1 || candles.length - cut + WARM < 150) throw new Error('אין מספיק נרות לפיצול בין מדגם פנימי לחיצוני');
  const ins = bt.run(candles.slice(0, cut), settings), oos = bt.run(candles.slice(cut - WARM), settings);
  return { cutIndex: cut, cutTime: candles[cut].t, inSample: { period: ins.period, stats: ins.stats, equityCurve: ins.equityCurve, trades: ins.trades, tradesTruncated: ins.stats.trades > ins.trades.length }, outOfSample: { period: { from: candles[cut].t, to: candles[candles.length - 1].t, candles: candles.length - cut }, stats: oos.stats, equityCurve: oos.equityCurve, trades: oos.trades, tradesTruncated: oos.stats.trades > oos.trades.length }, caveats: [...ins.caveats, 'הפיצול כרונולוגי. לאסטרטגיה אין פרמטרים שהותאמו, ולכן המדגם החיצוני בודק יציבות בין תקופות ולא "אימון".', 'אם תשנה את האסטרטגיה בעקבות התוצאות, המדגם החיצוני כבר אינו חיצוני.'] };
}
function judgeSplit(sp) {
  if (!sp) return [chk('backtest', 'בדיקה היסטורית (עלויות מלאות)', S.N, 'לא הורצה. הפעל בדיקת אימות היסטורית'), chk('oos', 'מדגם חיצוני (Out-of-sample)', S.N, 'לא הורץ')];
  const a = judge(sp.inSample.stats, CRITERIA.minTradesBacktest, 'backtest'), b = judge(sp.outOfSample.stats, CRITERIA.minTradesOOS, 'oos');
  a.title = 'בדיקה היסטורית (מדגם פנימי, עם ספרד/החלקה/עמלה)'; b.title = 'מדגם חיצוני (Out-of-sample)';
  a.detail += ` · תקופה ${sp.inSample.period.from.slice(0, 10)}–${sp.inSample.period.to.slice(0, 10)}`; b.detail += ` · תקופה ${sp.outOfSample.period.from.slice(0, 10)}–${sp.outOfSample.period.to.slice(0, 10)}`;
  if (b.status === S.P && a.metrics && a.metrics.profitFactor !== null && b.metrics.profitFactor < a.metrics.profitFactor * CRITERIA.oosMinPFRatio) { b.status = S.F; b.detail = `ירידה חדה מול המדגם הפנימי (PF ${b.metrics.profitFactor.toFixed(2)} מול ${a.metrics.profitFactor.toFixed(2)}). חשד להתאמת יתר`; }
  if (a.status === S.F || a.status === S.I) { if (b.status === S.P) b.detail += ' · שים לב: המדגם הפנימי לא עבר'; }
  return [a, b];
}

function dbConsistency(db, settings) {
  const trades = db.allTrades(), closed = trades.filter((t) => t.status === 'closed'), open = trades.filter((t) => t.status === 'open'), problems = [];
  if (!trades.length && !db.get('balance')) return chk('db', 'עקביות מסד נתונים והיסטוריית עסקאות', S.I, 'אין עסקאות לבדיקה', null);
  const start = db.get('start_balance', settings.startBalance), bal = db.get('balance', start), sum = closed.reduce((a, t) => a + t.pnl, 0);
  if (Math.abs(start + sum - bal) > CRITERIA.balanceTolerance) problems.push(`יתרה ${bal.toFixed(2)} ≠ פתיחה + סכום רווח/הפסד (${(start + sum).toFixed(2)})`);
  if (open.length > 1) problems.push(`${open.length} עסקאות פתוחות במקביל`);
  for (const t of closed) {
    const gross = ((t.side === 'BUY' ? t.exit_price - t.entry : t.entry - t.exit_price) / PIP) * (t.units * PIP), comm = t.units / 1e5 * (settings.commissionPerLot || 0) * 2;
    if (!Number.isFinite(t.pnl) || !Number.isFinite(t.exit_price) || !t.closed_at) problems.push(`עסקה #${t.id}: שדות סגירה חסרים`);
    else if (Math.abs(gross - comm - t.pnl) > 0.01 + Math.abs(t.pnl) * 1e-6 && (settings.commissionPerLot || 0) === 0) problems.push(`עסקה #${t.id}: רווח/הפסד שנשמר שונה מהחישוב מחדש`);
    if (t.closed_at < t.opened_at) problems.push(`עסקה #${t.id}: נסגרה לפני שנפתחה`);
    if (t.decision_id && !db.decision(t.decision_id)) problems.push(`עסקה #${t.id}: ההחלטה המקורית חסרה`);
  }
  for (const d of db.allDecisions(100)) { const n = db.agentRunCount(d.id); if (n !== 6) problems.push(`החלטה ${d.id}: ${n}/6 רשומות סוכן`); }
  return chk('db', 'עקביות מסד נתונים והיסטוריית עסקאות', problems.length ? S.F : S.P, problems.length ? problems.slice(0, 5).join('; ') : `יתרה תואמת את ההיסטוריה (${closed.length} עסקאות סגורות), עד עסקה פתוחה אחת, שישה סוכנים לכל החלטה`, { closed: closed.length, open: open.length, problems: problems.length });
}
function riskCompliance(db, settings) {
  const closed = db.closedTrades();
  if (closed.length < 5) return chk('risk', 'ניהול סיכון וגודל פוזיציה', S.I, `${closed.length} עסקאות סגורות מתוך 5 לפחות`, null);
  const bad = closed.filter((t) => t.r_mult < -CRITERIA.maxLossR), worst = Math.min(...closed.map((t) => t.r_mult)), badSize = closed.filter((t) => t.risk_usd <= 0 || Math.abs(t.units * PIP * t.sl_pips - t.risk_usd) > 0.01 * t.risk_usd);
  const f = bad.length || badSize.length;
  return chk('risk', 'ניהול סיכון וגודל פוזיציה', f ? S.F : S.P, f ? `${bad.length} עסקאות הפסידו יותר מ-${CRITERIA.maxLossR}R, ${badSize.length} עם גודל פוזיציה שאינו תואם את הסיכון` : `ההפסד הגרוע ביותר ${worst.toFixed(2)}R (מגבלה ${CRITERIA.maxLossR}R כולל פערים ועלויות). גודל הפוזיציה תואם את הסיכון בכל העסקאות`, { worstR: worst, trades: closed.length });
}
function agentExecution(db) {
  const ds = db.allDecisions(300);
  if (ds.length < CRITERIA.minDecisionsForAgentCheck) return chk('agents', 'ביצוע ששת הסוכנים', S.I, `${ds.length} החלטות מתוך ${CRITERIA.minDecisionsForAgentCheck} נדרשות. סוכן החדשות מדווח "לא זמין" כשאין לוח אירועים`, { decisions: ds.length });
  const per = {}, problems = []; let missing = 0, badOutput = 0;
  for (const d of ds) {
    if (!Array.isArray(d.reports) || d.reports.length !== 6) { missing++; continue; }
    for (const r of d.reports) {
      const p = (per[r.agent] ||= { name: r.name, ok: 0, unavailable: 0, error: 0 }); p[r.status] = (p[r.status] || 0) + 1;
      const valid = ['ok', 'unavailable', 'error'].includes(r.status) && Array.isArray(r.evidence) && Array.isArray(r.warnings) && ['BUY', 'SELL', 'NEUTRAL'].includes(r.bias) && Number.isFinite(r.score);
      if (!valid) badOutput++;
    }
    if (!['BUY', 'SELL', 'WAIT'].includes(d.action) || !(d.confidence >= 0 && d.confidence <= 0.85)) badOutput++;
  }
  const errs = Object.values(per).reduce((a, p) => a + (p.error || 0), 0);
  if (missing) problems.push(`${missing} החלטות בלי שישה דוחות`); if (badOutput) problems.push(`${badOutput} פלטים שאינם עומדים בסכמה`); if (errs) problems.push(`${errs} כשלי הרצה של סוכנים`);
  return chk('agents', 'ביצוע ששת הסוכנים', problems.length ? S.F : S.P, problems.length ? problems.join('; ') : `כל ששת הסוכנים רצו ב-${ds.length} החלטות אחרונות והפלטים תקינים לפי הסכמה. "לא זמין" (למשל חדשות בלי לוח) אינו כשל אך מוצג`, { decisions: ds.length, perAgent: per });
}
function decisionLogic(db) {
  const ds = db.allDecisions(500), c = { BUY: 0, SELL: 0, WAIT: 0 }; for (const d of ds) if (c[d.action] !== undefined) c[d.action]++;
  return { counts: c, total: ds.length };
}
function forward(db, settings) {
  const started = db.get('forward_start', null), auto = db.get('forward_auto', false) === true;
  if (!started) return chk('forward', 'בדיקה קדימה (Forward test, נייר)', S.N, 'מצב בדיקה קדימה כבוי ולא הופעל מעולם. הפעל אותו בלוח הבקרה כדי שהמערכת תפתח עסקאות נייר אוטומטית על נתוני שוק חדשים', { auto });
  const tr = db.closedBySrc('auto'), st = stats(tr.map((t) => ({ pnl: t.pnl, rMult: t.r_mult, closedAt: t.closed_at })), db.get('start_balance', settings.startBalance)), days = (Date.now() - started) / 864e5;
  const j = judge(st, CRITERIA.minTradesForward, 'forward');
  if (days < CRITERIA.minForwardDays && j.status !== S.F) { j.status = S.I; j.detail = `רק ${days.toFixed(1)} ימים מתוך ${CRITERIA.minForwardDays} הנדרשים · ` + j.detail; }
  j.title = 'בדיקה קדימה (Forward test, נייר)'; j.detail += auto ? ' · פעילה כעת' : ' · כבויה כעת'; j.metrics = { ...(j.metrics || {}), days: +days.toFixed(1), auto }; return j;
}
function marketData(view, db) {
  const out = [];
  out.push(view.status === 'connected' ? chk('api', 'חיבור API נתוני שוק', S.P, `מחובר · השהיה ${view.latencyMs}ms`, { latencyMs: view.latencyMs }) : view.status === 'not_configured' ? chk('api', 'חיבור API נתוני שוק', S.N, 'חסר מפתח API') : view.status === 'connecting' ? chk('api', 'חיבור API נתוני שוק', S.N, 'עדיין לא בוצעה קריאה') : chk('api', 'חיבור API נתוני שוק', S.F, view.error || view.status));
  if (view.ageSec === null || view.ageSec === undefined) out.push(chk('fresh', 'טריות נתוני שוק', S.N, 'אין נר לבדיקה'));
  else { const ok = view.ageSec <= CRITERIA.maxFreshnessSec; out.push(chk('fresh', 'טריות נתוני שוק', ok ? S.P : S.F, `גיל הנר האחרון ${Math.round(view.ageSec / 60)} דקות (מקסימום ${CRITERIA.maxFreshnessSec / 60}). בסוף שבוע השוק סגור`, { ageSec: view.ageSec })); }
  out.push(candleIntegrity(db.candles(5000)));
  return out;
}
// Self-consistency of stored candles (not a comparison with another source).
function candleIntegrity(cs) {
  if (cs.length < 50) return chk('integrity', 'שלמות נתוני נרות שמורים', S.I, `${cs.length} נרות שמורים מתוך 50 לפחות`);
  const p = []; let gaps = 0, dup = 0;
  for (let i = 0; i < cs.length; i++) {
    const c = cs[i]; if (![c.o, c.h, c.l, c.c].every(Number.isFinite) || c.h < Math.max(c.o, c.c) - 1e-12 || c.l > Math.min(c.o, c.c) + 1e-12 || c.l <= 0.5 || c.h >= 2) p.push(`נר ${c.t}: OHLC לא עקבי`);
    if (i) { const d = Date.parse(c.t) - Date.parse(cs[i - 1].t); if (d === 0) dup++; else if (d > 300000 && d <= 2 * 864e5 && !weekendGap(cs[i - 1].t, c.t)) gaps++; if (Math.abs(c.o - cs[i - 1].c) > 0.005) p.push(`קפיצה חריגה ב-${c.t}`); }
  }
  if (dup) p.push(`${dup} נרות כפולים`); if (gaps > 3) p.push(`${gaps} פערים בלתי צפויים ברצף הנרות`);
  return chk('integrity', 'שלמות נתוני נרות שמורים', p.length ? S.F : S.P, p.length ? p.slice(0, 4).join('; ') : `${cs.length} נרות: OHLC עקבי, בלי כפילויות ובלי פערים חריגים. (בדיקה פנימית, לא השוואה למקור אחר)`, { candles: cs.length });
}
const weekendGap = (a, b) => { const A = new Date(a), B = new Date(b); return (A.getUTCDay() === 5 || A.getUTCDay() === 6 || A.getUTCDay() === 0 || B.getUTCDay() === 0 || B.getUTCDay() === 1) && Date.parse(b) - Date.parse(a) <= 3 * 864e5; };

// Independent source cross-check (coarse sanity check against ECB daily reference rate; not tick-level accuracy).
function judgeCrosscheck(cc, view) {
  if (!cc) return chk('crosscheck', 'דיוק נתונים מול מקור עצמאי', S.N, 'לא בוצעה השוואה (לא הוגדר/אין חיבור/טרם רץ)');
  if (!cc.ok) return chk('crosscheck', 'דיוק נתונים מול מקור עצמאי', S.N, 'ההשוואה נכשלה, לכן לא נבדק: ' + cc.error, { at: cc.at });
  const dev = Math.abs(cc.ourPrice - cc.refRate) / cc.refRate * 100, ok = dev <= CRITERIA.crosscheckTolerancePct;
  return chk('crosscheck', 'דיוק נתונים מול מקור עצמאי', ok ? S.P : S.F, `${cc.ourPrice.toFixed(5)} מול ${cc.refRate.toFixed(5)} (${cc.source}, ${cc.refDate}): סטייה ${dev.toFixed(3)}% (סף ${CRITERIA.crosscheckTolerancePct}%). בדיקת שפיות גסה: שער ייחוס יומי, לא מחיר חי. תופסת זוג/סקאלה/הזנה שגויים, לא סטיות קטנות`, { deviationPct: dev, at: cc.at });
}
async function crosscheck({ url, ourPrice, timeout = 8000, fetchFn = fetch, now = Date.now() }) {
  const ac = new AbortController(), to = setTimeout(() => ac.abort(), timeout);
  try {
    const r = await fetchFn(url, { signal: ac.signal, redirect: 'error' }); if (!r.ok) return { ok: false, error: `HTTP ${r.status} מהמקור העצמאי`, at: now };
    const j = await r.json(), rate = j && j.rates && j.rates.USD, date = j && j.date;
    if (!(typeof rate === 'number' && rate > 0.5 && rate < 2) || typeof date !== 'string') return { ok: false, error: 'פורמט תגובה לא צפוי מהמקור העצמאי', at: now };
    if (!Number.isFinite(ourPrice)) return { ok: false, error: 'אין מחיר טרי מהספק הראשי להשוואה', at: now };
    return { ok: true, ourPrice, refRate: rate, refDate: date, source: 'Frankfurter (ECB)', at: now };
  } catch (e) { return { ok: false, error: e.name === 'AbortError' ? 'חריגת זמן' : require('./net').netReason(e) || String(e.message).slice(0, 100), at: now }; } finally { clearTimeout(to); }
}
function testReport(rep, now = Date.now()) {
  if (!rep) return [chk('tests', 'חבילת הבדיקות האוטומטית', S.N, 'לא הורצה. הרץ npm run test:report כדי ליצור דוח'), chk('resilience', 'עמידות: כשל API, נתונים חסרים, הפעלה מחדש', S.N, 'מכוסה בבדיקות האוטומטיות; אין דוח')];
  const age = (now - rep.at) / 864e5, stale = age > CRITERIA.testReportMaxAgeDays, st = rep.fail > 0 ? S.F : rep.tests === 0 ? S.N : stale ? S.I : S.P;
  const d = `${rep.pass}/${rep.tests} עברו, ${rep.fail} נכשלו · הורץ ${new Date(rep.at).toISOString().slice(0, 16)}Z${stale ? ' · הדוח ישן מדי' : ''}`;
  return [chk('tests', 'חבילת הבדיקות האוטומטית', st, d, { tests: rep.tests, pass: rep.pass, fail: rep.fail }), chk('resilience', 'עמידות: כשל API, נתונים חסרים, הפעלה מחדש', st, 'נבדקת בחבילת הבדיקות (כשל ספק, תגובות פגומות, חריגת זמן, התאוששות, הפעלה מחדש עם עסקה פתוחה). ' + d)];
}
function errorsCheck(db, now) {
  const n = db.errorCount(now - 864e5), list = db.errors(now - 864e5, 8);
  return chk('errors', 'שגיאות מערכת (24 שעות)', n > CRITERIA.maxErrors24h ? S.F : S.P, n ? `${n} שגיאות. האחרונה: ${list[0].source}: ${list[0].message}` : 'לא נרשמו שגיאות', { count24h: n, recent: list });
}

// Overall: never "profitable"/"reliable". PASSED only if every required check passed.
function overall(checks) {
  const req = checks.filter((c) => c.required !== false), has = (s) => req.filter((c) => c.status === s);
  const status = has(S.F).length ? S.F : has(S.N).length ? S.N : has(S.I).length ? S.I : S.P;
  const text = { FAILED: 'נכשלה לפחות בדיקה אחת. ראה פירוט', NOT_TESTED: 'חלק מהבדיקות לא הורצו, לכן אין מסקנה', INSUFFICIENT_DATA: 'אין מספיק נתונים כדי להגיע למסקנה', PASSED: 'כל הבדיקות עמדו בקריטריונים המוצהרים על המדגמים שנבדקו. זה אינו אישור לרווחיות או לאמינות עתידית, ואינו המלצה לסחור בכסף אמיתי' }[status];
  return { status, text, counts: { PASSED: has(S.P).length, FAILED: has(S.F).length, INSUFFICIENT_DATA: has(S.I).length, NOT_TESTED: has(S.N).length, total: req.length }, disclaimer: 'סימולציה בלבד. תוצאות היסטוריות ותוצאות נייר אינן מבטיחות תוצאות עתידיות.' };
}
function build({ view, db, settings, hist, crossRes, tests, now = Date.now() }) {
  const checks = [...marketData(view, db)];
  checks.splice(2, 0, judgeCrosscheck(crossRes, view));
  const ds = decisionLogic(db); const ag = agentExecution(db); checks.push(ag);
  const [a, b] = judgeSplit(hist && hist.split); checks.push(a, b, forward(db, settings), riskCompliance(db, settings), dbConsistency(db, settings), errorsCheck(db, now), ...testReport(tests, now));
  const o = overall(checks);
  return { generatedAt: new Date(now).toISOString(), overall: o, criteria: CRITERIA, checks, decisionDistribution: ds, historical: hist ? { at: hist.at, source: hist.source, candles: hist.candles, inSample: hist.split.inSample.stats && brief(hist.split.inSample.stats), outOfSample: brief(hist.split.outOfSample.stats), cutTime: hist.split.cutTime, caveats: hist.split.caveats } : null };
}
module.exports = { S, CRITERIA, judge, splitRun, judgeSplit, dbConsistency, riskCompliance, agentExecution, decisionLogic, forward, candleIntegrity, crosscheck, judgeCrosscheck, testReport, errorsCheck, overall, build, brief };
