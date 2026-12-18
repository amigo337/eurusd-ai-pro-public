'use strict';
// Usage: npm run backtest -- path\to\candles.csv     (columns: datetime,open,high,low,close; UTC; M5)
const fs = require('fs');
const bt = require('./lib/backtest');
const { DEFAULTS } = require('./lib/analysis');
const file = process.argv[2];
if (!file) { console.error('שימוש: npm run backtest -- candles.csv'); process.exit(1); }
const rows = fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).filter((l) => /^\d/.test(l));
const candles = rows.map((l) => { const [d, o, h, lo, c] = l.split(/[,;\t]/); return { t: new Date(String(d).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(d) ? '' : 'Z')).toISOString(), o: +o, h: +h, l: +lo, c: +c }; }).sort((a, b) => a.t.localeCompare(b.t));
try {
  const r = bt.run(candles, DEFAULTS), s = r.stats;
  console.log(`נרות: ${r.period.candles} (${r.period.from} עד ${r.period.to})`);
  console.log(`עסקאות: ${s.trades} · הצלחה: ${s.winRate === null ? '-' : (s.winRate * 100).toFixed(1) + '%'} · פרופיט פקטור: ${s.profitFactor === null ? '-' : s.profitFactor.toFixed(2)} · ירידה מקס׳: ${s.maxDrawdownPct.toFixed(2)}% · נטו: ${s.net.toFixed(2)}$`);
  console.log('הסתייגויות:\n - ' + r.caveats.join('\n - '));
} catch (e) { console.error('שגיאה:', e.message); process.exit(1); }
