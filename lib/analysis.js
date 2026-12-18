'use strict';
// Six rule-based agents + decision engine. Deterministic, explainable, no external AI service.
// Heuristic scores are NOT probabilities and carry NO profitability claim.
const { PIP, clamp, median, ema, atr, rsi, macd, swings, snapshot } = require('./indicators');

const DEFAULTS = { spreadPips: 0.8, slipPips: 0.2, riskPct: 1, dailyLossPct: 3, minRR: 1.5, minStopPips: 4, maxStopPips: 25, commissionPerLot: 0, startBalance: 10000 };
const LIMITS = { spreadPips: [0, 10], slipPips: [0, 10], riskPct: [0.1, 5], dailyLossPct: [0.5, 20], minRR: [1, 5], minStopPips: [1, 50], maxStopPips: [5, 200], commissionPerLot: [0, 50], startBalance: [100, 1e7] };
const CONF_FORMULA = 'ביטחון = |ציון משוקלל| × (מספר סוכני ניתוח פעילים / 3), מוגבל ל-0.85; ×0.7 אם סוכן מרכזי מתנגד; מוגבל ל-0.6 אם אין לוח חדשות עדכני; מוגבל ל-0.5 כשההחלטה WAIT. ציון משוקלל = 0.3×אנליסט שוק + 0.3×פרייס אקשן + 0.4×סקאלפינג.';
function validateSettings(inp) {
  const out = {};
  for (const k of Object.keys(inp || {})) {
    if (!LIMITS[k]) throw new Error(`הגדרה לא מוכרת: ${k.slice(0, 30)}`);
    const v = inp[k]; if (typeof v !== 'number' || !Number.isFinite(v) || v < LIMITS[k][0] || v > LIMITS[k][1]) throw new Error(`ערך לא תקין ל-${k} (טווח ${LIMITS[k].join('–')})`);
    out[k] = v;
  }
  return out;
}
const f5 = (x) => Math.round(x * 1e5) / 1e5;
const pips = (d) => Math.round((d / PIP) * 10) / 10;
const sgn = (s) => (s > 0.25 ? 'BUY' : s < -0.25 ? 'SELL' : 'NEUTRAL');
const rep = (agent, name, o) => ({ agent, name, status: 'ok', bias: 'NEUTRAL', score: 0, evidence: [], warnings: [], data: {}, ...o });

function marketAnalyst(x) {
  const c = x.c, n = c.length - 1, cl = c.map((k) => k.c), e20 = ema(cl, 20), e50 = ema(cl, 50), a = atr(c, 14), A = a[n];
  const sep = (e20[n] - e50[n]) / A, slope = (e20[n] - e20[n - 5]) / A;
  const volRatio = A / median(a.slice(-100)), vol = volRatio > 1.8 ? 'high' : volRatio < 0.6 ? 'low' : 'normal';
  const sw = swings(c, 3), H = sw.H.slice(-2), L = sw.L.slice(-2);
  let st = 'range', ss = 0;
  if (H.length === 2 && L.length === 2) { if (H[1].p > H[0].p && L[1].p > L[0].p) { st = 'uptrend'; ss = 1; } else if (H[1].p < H[0].p && L[1].p < L[0].p) { st = 'downtrend'; ss = -1; } }
  const M = macd(cl), ml = M.line[n] / A;
  const score = clamp(0.35 * clamp(sep / 1.5) + 0.25 * clamp(slope / 0.8) + 0.15 * ss + 0.25 * clamp(ml / 0.6));
  const ev = [`EMA20 ${sep >= 0 ? 'מעל' : 'מתחת'} EMA50 (מרחק ${Math.abs(sep).toFixed(2)} ATR)`, `שיפוע EMA20: ${slope >= 0 ? 'עולה' : 'יורד'} (${slope.toFixed(2)} ATR ב-5 נרות)`, `MACD ${M.line[n] >= 0 ? 'מעל' : 'מתחת'} לאפס (${(M.line[n] / PIP).toFixed(2)} פיפס), היסטוגרמה ${M.hist[n] >= 0 ? 'חיובית' : 'שלילית'}`, `מבנה שוק: ${{ uptrend: 'שיאים ושפלים עולים', downtrend: 'שיאים ושפלים יורדים', range: 'ללא מבנה ברור' }[st]}`];
  return rep(1, 'אנליסט שוק', { score, bias: sgn(score), evidence: ev, warnings: vol === 'high' ? ['תנודתיות גבוהה מהרגיל'] : vol === 'low' ? ['תנודתיות נמוכה'] : [], data: { trend: st, strength: +Math.abs(sep).toFixed(2), volatility: vol, volRatio: +volRatio.toFixed(2), atrPips: pips(A) } });
}

function priceAction(x) {
  const c = x.c, n = c.length - 1, k = c[n], p = c[n - 1], body = Math.abs(k.c - k.o), rng = k.h - k.l || 1e-9;
  const up = k.h - Math.max(k.o, k.c), lo = Math.min(k.o, k.c) - k.l, sw = swings(c, 3), lastH = sw.H[sw.H.length - 1], lastL = sw.L[sw.L.length - 1];
  let s = 0; const ev = [];
  if (p.c < p.o && k.c > k.o && k.c >= p.o && k.o <= p.c) { s += 0.35; ev.push('נר בולע שורי'); }
  if (p.c > p.o && k.c < k.o && k.c <= p.o && k.o >= p.c) { s -= 0.35; ev.push('נר בולע דובי'); }
  if (lo >= 2 * body && lo >= 0.6 * rng && (k.c - k.l) / rng > 0.66) { s += 0.35; ev.push('נר סיכה שורי (דחייה מלמטה)'); }
  if (up >= 2 * body && up >= 0.6 * rng && (k.h - k.c) / rng > 0.66) { s -= 0.35; ev.push('נר סיכה דובי (דחייה מלמעלה)'); }
  if (lastH && k.c > lastH.p && body > 0.5 * rng) { s += 0.4; ev.push(`פריצה מעל שיא ${f5(lastH.p)}`); }
  if (lastL && k.c < lastL.p && body > 0.5 * rng) { s -= 0.4; ev.push(`פריצה מתחת לשפל ${f5(lastL.p)}`); }
  if (lastH && k.h > lastH.p && k.c < lastH.p) { s -= 0.4; ev.push('פריצת שווא מעל התנגדות (דחייה)'); }
  if (lastL && k.l < lastL.p && k.c > lastL.p) { s += 0.4; ev.push('פריצת שווא מתחת לתמיכה (דחייה)'); }
  const H2 = sw.H.slice(-2), L2 = sw.L.slice(-2);
  if (H2.length === 2 && H2[1].p < H2[0].p && k.c > H2[1].p) { s += 0.3; ev.push('שינוי מבנה שורי (סגירה מעל שיא נמוך יותר)'); }
  if (L2.length === 2 && L2[1].p > L2[0].p && k.c < L2[1].p) { s -= 0.3; ev.push('שינוי מבנה דובי (סגירה מתחת לשפל גבוה יותר)'); }
  s = clamp(s); if (!ev.length) ev.push('אין תבנית פרייס אקשן בולטת בנר האחרון');
  return rep(2, 'אנליסט פרייס אקשן', { score: s, bias: sgn(s), evidence: ev, data: { resistance: lastH ? f5(lastH.p) : null, support: lastL ? f5(lastL.p) : null, resistancePips: lastH ? pips(lastH.p - k.c) : null, supportPips: lastL ? pips(k.c - lastL.p) : null } });
}

function scalping(x) {
  const c = x.c, n = c.length - 1, k = c[n], cl = c.map((q) => q.c), e9 = ema(cl, 9), e20 = ema(cl, 20), e50 = ema(cl, 50), A = atr(c, 14)[n], r = rsi(cl, 14), sw = swings(c, 3);
  const up = e20[n] > e50[n], dn = e20[n] < e50[n], l3 = Math.min(...c.slice(-3).map((q) => q.l)), h3 = Math.max(...c.slice(-3).map((q) => q.h));
  const longSetup = up && l3 <= e20[n] + 0.3 * A && k.c > e20[n] && k.c > k.o && r[n] > 45 && r[n] < 72;
  const shortSetup = dn && h3 >= e20[n] - 0.3 * A && k.c < e20[n] && k.c < k.o && r[n] < 55 && r[n] > 28;
  const mom = clamp((r[n] - 50) / 25);
  let side = longSetup ? 'BUY' : shortSetup ? 'SELL' : null, score = clamp(0.15 * mom), ev = [`RSI(14) = ${r[n].toFixed(1)}`], setup = null;
  if (side) {
    const d = side === 'BUY' ? 1 : -1; score = clamp(d * 0.7 + 0.3 * mom * d);
    ev.push(side === 'BUY' ? 'מגמה עולה, פולבק ל-EMA20 וחזרה כלפי מעלה' : 'מגמה יורדת, פולבק ל-EMA20 וחזרה כלפי מטה');
    const entry = k.c, piv = side === 'BUY' ? sw.L.filter((q) => q.p < entry).slice(-1)[0] : sw.H.filter((q) => q.p > entry).slice(-1)[0];
    const dist = piv ? Math.abs(entry - piv.p) / A : null; let sl;
    if (piv && dist >= 0.6 && dist <= 2.2) { sl = piv.p - d * 0.2 * A; ev.push(`סטופ מעבר לנקודת מבנה ${f5(piv.p)}`); } else { sl = entry - d * 1.2 * A; ev.push('סטופ מבוסס ATR (1.2×) כי אין נקודת מבנה מתאימה'); }
    const risk = Math.abs(entry - sl), tp = entry + d * 1.6 * risk;
    setup = { side, entry: f5(entry), sl: f5(sl), tp: f5(tp), rr: 1.6, slPips: pips(risk), tpPips: pips(1.6 * risk) };
  } else ev.push('אין סטאפ סקאלפינג פעיל (פולבק בכיוון המגמה)');
  return rep(3, 'אנליסט סקאלפינג', { score, bias: setup ? side : 'NEUTRAL', evidence: ev, data: { setup, atrPips: pips(A) } });
}

function news(x) {
  if (!x.calendarFresh) return rep(4, 'אנליסט חדשות', { status: 'unavailable', warnings: ['אין לוח כלכלי עדכני. אין מקור אוטומטי; ערכים ידניים לא עודכנו ב-7 הימים האחרונים.'], data: { blackout: null } });
  const hi = x.events.filter((e) => e.impact === 'high' && x.now - e.ts <= 15 * 60e3 && e.ts - x.now <= 30 * 60e3);
  const soon = x.events.filter((e) => e.ts > x.now && e.ts - x.now <= 60 * 60e3);
  return rep(4, 'אנליסט חדשות', { evidence: [`${soon.length} אירועים בשעה הקרובה (לוח ידני)`], warnings: hi.length ? [`אירוע בעל השפעה גבוהה: ${hi[0].title}. לא מתאים למסחר.`] : [], data: { blackout: hi.length > 0, upcoming: soon.map((e) => ({ title: e.title, ts: e.ts, impact: e.impact })) } });
}

function risk(p, x, s) {
  const checks = [], add = (name, ok, detail, veto = true) => checks.push({ name, ok, detail, veto });
  const last = x.c[x.c.length - 1], ageMin = (x.now - (Date.parse(last.t) + 300e3)) / 60e3;
  if (!x.skipFresh) add('טריות נתונים', ageMin <= 10, `הנר הסגור האחרון בן ${Math.max(0, ageMin).toFixed(1)} דקות`);
  add('רמות תקינות', p.side === 'BUY' ? p.sl < p.entry && p.entry < p.tp : p.tp < p.entry && p.entry < p.sl, 'סטופ/כניסה/טייק בסדר הנכון');
  add('יחס סיכוי/סיכון', p.rr >= s.minRR, `${p.rr} (מינימום ${s.minRR})`);
  add('גודל סטופ', p.slPips >= s.minStopPips && p.slPips <= s.maxStopPips, `${p.slPips} פיפס (טווח ${s.minStopPips}–${s.maxStopPips})`);
  add('ספרד מול סטופ', s.spreadPips <= 0.2 * p.slPips, `ספרד מוערך ${s.spreadPips} פיפס = ${(100 * s.spreadPips / p.slPips).toFixed(0)}% מהסטופ (מקסימום 20%)`);
  add('החלקה', s.slipPips <= 0.25 * p.slPips, `החלקה מוערכת ${s.slipPips} פיפס`);
  const vr = x.volRatio; add('תנודתיות', !(vr > 2.5), `יחס ATR לחציון: ${vr ? vr.toFixed(2) : 'n/a'} (חסימה מעל 2.5)`);
  const d = new Date(Date.parse(last.t) + 300e3), dow = d.getUTCDay(), h = d.getUTCHours();
  add('שעות מסחר', !((dow === 5 && h >= 21) || dow === 6 || (dow === 0 && h < 22) || h === 21), 'לא בסוף שבוע ולא בשעת הרולאובר');
  add('חדשות', x.newsBlackout !== true, x.newsBlackout === null ? 'לא ידוע (אין לוח כלכלי)' : x.newsBlackout ? 'אירוע בעל השפעה גבוהה קרוב' : 'אין אירוע קרוב', x.newsBlackout === true);
  const a = x.account || {};
  add('עצירת חירום', !a.halted, a.halted ? 'פעילה' : 'כבויה'); add('עסקה פתוחה', !a.openPos, a.openPos ? 'כבר קיימת עסקה פתוחה' : 'אין');
  add('הפסד יומי', !(a.dailyLossPct >= s.dailyLossPct), `${(a.dailyLossPct || 0).toFixed(2)}% מתוך ${s.dailyLossPct}%`);
  const vetoes = checks.filter((q) => !q.ok && q.veto);
  return { approved: vetoes.length === 0, checks, vetoes: vetoes.map((q) => `${q.name}: ${q.detail}`) };
}

// x: {c: CLOSED candles ascending (>=60), now(ms), settings, events, calendarFresh, account, skipFresh}
function decide(x) {
  const s = { ...DEFAULTS, ...(x.settings || {}) }, ts = new Date(x.now).toISOString(), reports = [];
  const run = (fn, id, name) => { try { if (!x.c || x.c.length < 60) return rep(id, name, { status: 'unavailable', warnings: ['נדרשים לפחות 60 נרות סגורים'] }); return fn(x); } catch (e) { return rep(id, name, { status: 'error', warnings: ['הסוכן נכשל: ' + String(e.message).slice(0, 120)] }); } };
  const m = run(marketAnalyst, 1, 'אנליסט שוק'), pa = run(priceAction, 2, 'אנליסט פרייס אקשן'), sc = run(scalping, 3, 'אנליסט סקאלפינג'), nw = run(news, 4, 'אנליסט חדשות');
  const ok3 = [m, pa, sc].filter((r) => r.status === 'ok'), W = { 1: 0.3, 2: 0.3, 3: 0.4 };
  const wsum = ok3.reduce((t, r) => t + W[r.agent], 0), wscore = wsum ? ok3.reduce((t, r) => t + W[r.agent] * r.score, 0) / wsum : 0;
  const side = wscore >= 0.3 ? 'BUY' : wscore <= -0.3 ? 'SELL' : null, setup = sc.status === 'ok' ? sc.data.setup : null;
  const agree = side ? ok3.filter((r) => r.bias === side).length : 0, opp = side ? ok3.filter((r) => (side === 'BUY' ? r.score <= -0.3 : r.score >= 0.3)) : [];
  let proposal = null, rk = null; const reasons = [];
  if (!side) reasons.push('הציון המשוקלל חלש מדי לכיוון כלשהו');
  else if (!setup || setup.side !== side) reasons.push('אין סטאפ סקאלפינג התואם לכיוון המשוקלל');
  else if (agree < 2) reasons.push('פחות משני סוכנים מסכימים על הכיוון');
  else if (opp.length) reasons.push('סוכן מרכזי מתנגד בחוזקה: ' + opp.map((r) => r.name).join(', '));
  else proposal = setup;
  const a4 = atr(x.c, 14), vr = a4[a4.length - 1] / median(a4.slice(-100));
  if (proposal) { rk = risk(proposal, { ...x, volRatio: vr, newsBlackout: nw.status === 'ok' ? nw.data.blackout : null }, s); if (!rk.approved) reasons.push(...rk.vetoes.map((v) => 'וטו מנהל סיכונים: ' + v)); }
  const action = proposal && rk && rk.approved ? proposal.side : 'WAIT';
  let conf = side ? Math.min(0.85, Math.abs(wscore) * (ok3.length / 3)) : 0;
  if (nw.status !== 'ok') conf = Math.min(conf, 0.6); if (opp.length) conf *= 0.7; if (action === 'WAIT') conf = Math.min(conf, 0.5);
  const supporting = side ? ok3.filter((r) => r.bias === side).flatMap((r) => r.evidence.map((e) => `${r.name}: ${e}`)) : [];
  const conflicting = [...ok3.filter((r) => side && r.bias !== side).flatMap((r) => [`${r.name}: נוטה ${r.bias === 'NEUTRAL' ? 'לנייטרלי' : r.bias}`]), ...[m, pa, sc, nw].flatMap((r) => r.warnings.map((w) => `${r.name}: ${w}`))];
  const r5 = { agent: 5, name: 'מנהל סיכונים', status: proposal ? 'ok' : 'ok', bias: 'NEUTRAL', score: 0, evidence: rk ? rk.checks.map((q) => `${q.ok ? '✓' : '✗'} ${q.name}: ${q.detail}`) : ['לא הוצעה עסקה לבדיקה'], warnings: rk ? rk.vetoes : [], data: { approved: rk ? rk.approved : null, checks: rk ? rk.checks : [] } };
  const r6 = { agent: 6, name: 'סוכן החלטה סופי', status: 'ok', bias: action === 'WAIT' ? 'NEUTRAL' : action, score: wscore, evidence: [`ציון משוקלל ${wscore.toFixed(2)} מ-${ok3.length}/3 סוכני ניתוח`, `החלטה: ${action}`], warnings: reasons, data: {} };
  reports.push(m, pa, sc, nw, r5, r6);
  const last = x.c[x.c.length - 1];
  let indicators = null; try { indicators = snapshot(x.c); } catch (_) { /* optional */ }
  return { ts, candleTime: last.t, price: last.c, action, confidence: +conf.toFixed(2), confidenceNote: 'ציון היוריסטי של עוצמת האות. אינו הסתברות להצלחה.', confidenceFormula: CONF_FORMULA, indicators, side, weightedScore: +wscore.toFixed(3), proposal: action === 'WAIT' ? null : proposal, rejectedProposal: action === 'WAIT' ? proposal : null, risk: rk, supporting, conflicting, rejectionReasons: reasons, reports };
}
module.exports = { decide, DEFAULTS, LIMITS, validateSettings, risk, pips, f5 };
