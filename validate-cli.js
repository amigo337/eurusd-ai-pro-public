'use strict';
// Out-of-sample validation of a CSV of historical 5-minute candles you provide (no network needed).
// Usage: npm run validate -- history.csv      CSV columns: datetime,open,high,low,close (header optional, oldest first or newest first)
const fs = require('fs');
const V = require('./lib/validation');
const { DEFAULTS } = require('./lib/analysis');
const f = process.argv[2];
if (!f) { console.error('שימוש: npm run validate -- history.csv'); process.exit(1); }
const rows = fs.readFileSync(f, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => l.split(/[,;\t]/));
const cs = []; for (const r of rows) { const t = Date.parse(r[0].replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(r[0]) ? '' : 'Z')), [o, h, l, c] = r.slice(1, 5).map(Number); if (Number.isFinite(t) && [o, h, l, c].every(Number.isFinite)) cs.push({ t: new Date(t).toISOString(), o, h, l, c }); }
cs.sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
if (cs.length < 1000) { console.error(`נמצאו ${cs.length} נרות תקינים. נדרשים לפחות 1,000`); process.exit(1); }
let sp; try { sp = V.splitRun(cs, DEFAULTS); } catch (e) { console.error(e.message); process.exit(1); }
const [a, b] = V.judgeSplit(sp), fmt = (m) => m ? `עסקאות ${m.trades} · הצלחה ${m.winRate === null ? 'n/a' : (m.winRate * 100).toFixed(0) + '%'} · PF ${m.profitFactor === null ? 'n/a' : m.profitFactor.toFixed(2)} · DD ${m.maxDrawdownPct.toFixed(1)}% · תשואה ${m.totalReturnPct.toFixed(2)}%` : '';
console.log(`נרות: ${cs.length} (${cs[0].t} – ${cs[cs.length - 1].t}) · נקודת חיתוך ${sp.cutTime}`);
console.log(`\n[${a.status}] מדגם פנימי: ${fmt(a.metrics)}\n   ${a.detail}`); console.log(`\n[${b.status}] מדגם חיצוני: ${fmt(b.metrics)}\n   ${b.detail}`);
console.log('\n' + sp.caveats.map((x) => '• ' + x).join('\n')); console.log('\nPASSED אינו אישור לרווחיות. זו בדיקה היסטורית בלבד; חסרות בדיקה קדימה (נייר) והשוואה למקור עצמאי.');
process.exit(a.status === 'FAILED' || b.status === 'FAILED' ? 1 : 0);
