'use strict';
// Runs the automated suite and writes a machine-readable report that the Reliability Dashboard reads.
// The numbers come only from the real test run output (TAP summary); nothing is estimated.
const { spawnSync } = require('child_process'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), pkg = require(path.join(root, 'package.json'));
const files = pkg.scripts.test.split(/\s+/).filter((x) => x.startsWith('test/'));
const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--test', ...files], { cwd: root, encoding: 'utf8', timeout: 600000 });
const out = (r.stdout || '') + (r.stderr || ''), g = (k) => { const m = out.match(new RegExp('^# ' + k + ' (\\d+)', 'm')); return m ? Number(m[1]) : NaN; };
const rep = { at: Date.now(), tests: g('tests'), pass: g('pass'), fail: g('fail') };
if (![rep.tests, rep.pass, rep.fail].every(Number.isFinite)) { console.error('לא ניתן לקרוא את סיכום הבדיקות:\n' + out.slice(-800)); process.exit(2); }
const dest = process.env.TEST_REPORT_PATH || path.join(root, 'data', 'test-report.json');
fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, JSON.stringify(rep));
console.log(`בדיקות: ${rep.tests} · עברו: ${rep.pass} · נכשלו: ${rep.fail} → ${dest}`);
process.exit(rep.fail > 0 || r.status !== 0 ? 1 : 0);
