'use strict';
// Runs the REAL public/app.js in a stub DOM against the REAL server (mock provider). Not a browser: it proves no runtime errors
// in the render paths and that hostile text is escaped. Real-browser behavior (layout, TradingView) is NOT covered here.
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http'), fs = require('fs'), path = require('path'), vm = require('vm');
const { createApp } = require('../server.js');
const EVIL = '<img src=x onerror=alert(1)>';

test('ui: renders without errors and escapes hostile provider/calendar text', async () => {
  let mode = 'ok';
  const up = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); const t = new Date(Math.floor(Date.now() / 300000) * 300000).toISOString().slice(0, 19).replace('T', ' ');
    res.end(JSON.stringify(mode === 'ok' ? { status: 'ok', values: [{ datetime: t, open: '1.1', high: '1.1002', low: '1.0998', close: '1.1001' }] } : { status: 'error', code: 400, message: EVIL })); });
  await new Promise((ok) => up.listen(0, '127.0.0.1', ok));
  const app = createApp({ CROSSCHECK_ENABLED: '0', DB_PATH: ':memory:', AUDIT_LOG_DIR: fs.mkdtempSync('/tmp/ui-'), TWELVEDATA_API_KEY: 'K1234567', TWELVEDATA_BASE_URL: `http://127.0.0.1:${up.address().port}` });
  await new Promise((ok) => app.server.listen(0, '127.0.0.1', ok)); const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    await app.pollOnce(); mode = 'err'; await app.pollOnce(); // ok -> error transition creates a provider_down notification containing hostile text
    await fetch(base + '/api/events', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'eurusd-ui' }, body: JSON.stringify({ ts: new Date(Date.now() + 3600e3).toISOString(), title: EVIL, impact: 'high' }) });
    const els = {}; const mk = (id) => ({ id, innerHTML: '', textContent: '', className: '', style: {}, disabled: false, value: '', dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, onclick: null, querySelector: () => null });
    const doc = { getElementById: (id) => (els[id] ||= mk(id)), createElement: () => ({}), head: { appendChild() {} }, querySelectorAll: () => [] };
    const sb = { document: doc, location: { href: '' }, fetch: (u, o) => fetch(base + u, o), setInterval: () => 0, confirm: () => true, console, URL };
    vm.createContext(sb); vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8'), sb);
    await sb.pullAll(); await sb.pullSlow(); await new Promise((r) => setTimeout(r, 100));
    await sb.loadTf(true); await sb.pullHealth(); for (const id of ['tfbar', 'ind', 'health']) assert.ok(els[id] && els[id].innerHTML, 'rendered: ' + id);
    assert.match(els.tfbar.innerHTML, /M1[\s\S]*D1/); assert.match(els.health.innerHTML, /מסד נתונים/);
    for (const id of ['banner', 'notes', 'evlist', 'dec', 'agents', 'stats', 'hist', 'acct', 'open']) assert.ok(els[id], 'element touched: ' + id);
    assert.match(els.banner.innerHTML, /&lt;img/, 'provider error shown escaped'); assert.ok(!els.banner.innerHTML.includes('<img'), 'banner has no raw tag');
    assert.match(els.notes.innerHTML, /&lt;img/); assert.ok(!els.notes.innerHTML.includes('<img')); assert.match(els.evlist.innerHTML, /&lt;img/); assert.ok(!els.evlist.innerHTML.includes('<img'));
    for (const [id, e] of Object.entries(els)) { assert.ok(!/<img/i.test(e.innerHTML), 'no raw hostile tag in #' + id); const t = e.innerHTML.replace(/&lt;img[^&]*&gt;/g, ''); assert.ok(!/onerror/i.test(t), 'no onerror outside escaped text in #' + id); }
    assert.equal(els.price.textContent, 'אין מחיר שמיש'); assert.equal(els.appr.disabled, true, 'cannot approve without data');
    assert.equal(sb.location.href, '', 'not redirected to login (auth off in local mode)');
  } finally { await app.stop(); up.closeAllConnections?.(); up.close(); }
});
