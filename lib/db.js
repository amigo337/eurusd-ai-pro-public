'use strict';
const fs = require('fs'), path = require('path');
const { DatabaseSync } = require('node:sqlite');
function open(file) {
  if (file !== ':memory:') { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); }
  const db = new DatabaseSync(file);
  if (file !== ':memory:') { try { fs.chmodSync(file, 0o600); } catch (_) { /* windows */ } }
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS candles(t TEXT PRIMARY KEY, o REAL, h REAL, l REAL, c REAL);
  CREATE TABLE IF NOT EXISTS decisions(id TEXT PRIMARY KEY, ts TEXT, candle_time TEXT, action TEXT, confidence REAL, status TEXT, json TEXT);
  CREATE TABLE IF NOT EXISTS agent_runs(id INTEGER PRIMARY KEY AUTOINCREMENT, decision_id TEXT, agent INTEGER, status TEXT, json TEXT, ts TEXT);
  CREATE TABLE IF NOT EXISTS sim_trades(id INTEGER PRIMARY KEY AUTOINCREMENT, decision_id TEXT, side TEXT, entry REAL, sl REAL, tp REAL, units REAL, risk_usd REAL, sl_pips REAL, opened_at INTEGER, entry_candle TEXT, last_eval TEXT, status TEXT, exit_price REAL, closed_at INTEGER, reason TEXT, pnl REAL, r_mult REAL, costs REAL, src TEXT);
  CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, type TEXT, title TEXT, body TEXT, telegram TEXT);
  CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, title TEXT, impact TEXT, created_at INTEGER, notified INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS backtests(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, params TEXT, result TEXT);
  CREATE TABLE IF NOT EXISTS webhook_events(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, dedupe TEXT, status TEXT, reason TEXT, payload TEXT);
  CREATE TABLE IF NOT EXISTS system_errors(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, source TEXT, message TEXT);
  CREATE INDEX IF NOT EXISTS ix_dec_candle ON decisions(candle_time); CREATE INDEX IF NOT EXISTS ix_tr_status ON sim_trades(status);`);
  const q = (sql) => db.prepare(sql);
  const S = { kvGet: q('SELECT v FROM kv WHERE k=?'), kvSet: q('INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v') };
  return {
    raw: db, close: () => db.close(),
    get(k, d = null) { const r = S.kvGet.get(k); return r ? JSON.parse(r.v) : d; },
    set(k, v) { S.kvSet.run(k, JSON.stringify(v)); },
    upsertCandles(cs) { const st = q('INSERT OR REPLACE INTO candles(t,o,h,l,c) VALUES(?,?,?,?,?)'); db.exec('BEGIN'); try { for (const c of cs) st.run(c.t, c.o, c.h, c.l, c.c); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } },
    candles(limit = 5000) { return q('SELECT t,o,h,l,c FROM candles ORDER BY t DESC LIMIT ?').all(limit).reverse(); },
    decisionByCandle: (ct) => q('SELECT id FROM decisions WHERE candle_time=?').get(ct),
    insertDecision(d, status) { q('INSERT INTO decisions(id,ts,candle_time,action,confidence,status,json) VALUES(?,?,?,?,?,?,?)').run(d.id, d.ts, d.candleTime, d.action, d.confidence, status, JSON.stringify(d)); const ar = q('INSERT INTO agent_runs(decision_id,agent,status,json,ts) VALUES(?,?,?,?,?)'); for (const r of d.reports) ar.run(d.id, r.agent, r.status, JSON.stringify(r), d.ts); },
    decision(id) { const r = q('SELECT status,json FROM decisions WHERE id=?').get(id); return r ? { ...JSON.parse(r.json), status: r.status } : null; },
    latestDecision() { const r = q('SELECT status,json FROM decisions ORDER BY candle_time DESC LIMIT 1').get(); return r ? { ...JSON.parse(r.json), status: r.status } : null; },
    recentDecisions(n = 20) { return q('SELECT id,ts,candle_time,action,confidence,status FROM decisions ORDER BY candle_time DESC LIMIT ?').all(n); },
    setDecisionStatus(id, st) { q('UPDATE decisions SET status=? WHERE id=?').run(st, id); },
    expirePending(exceptId) { q("UPDATE decisions SET status='expired' WHERE status='pending' AND id<>?").run(exceptId || ''); },
    openTrade: () => q("SELECT * FROM sim_trades WHERE status='open' ORDER BY id DESC LIMIT 1").get() || null,
    insertTrade(t) { return Number(q('INSERT INTO sim_trades(decision_id,side,entry,sl,tp,units,risk_usd,sl_pips,opened_at,entry_candle,last_eval,status,src) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(t.decision_id, t.side, t.entry, t.sl, t.tp, t.units, t.risk_usd, t.sl_pips, t.opened_at, t.entry_candle, t.entry_candle, 'open', t.src).lastInsertRowid); },
    setLastEval: (id, t) => q('UPDATE sim_trades SET last_eval=? WHERE id=?').run(t, id),
    closeTrade: (id, x) => q("UPDATE sim_trades SET status='closed', exit_price=?, closed_at=?, reason=?, pnl=?, r_mult=?, costs=? WHERE id=?").run(x.exit, x.at, x.reason, x.pnl, x.rMult, x.costs, id),
    trades: (n = 50) => q("SELECT * FROM sim_trades ORDER BY id DESC LIMIT ?").all(n),
    closedTrades: () => q("SELECT * FROM sim_trades WHERE status='closed' ORDER BY closed_at ASC").all(),
    resetTrades() { q('DELETE FROM sim_trades').run(); },
    notify(type, title, body) { return Number(q('INSERT INTO notifications(ts,type,title,body,telegram) VALUES(?,?,?,?,?)').run(Date.now(), type, title, String(body || '').slice(0, 2000), 'skipped').lastInsertRowid); },
    setTg: (id, s) => q('UPDATE notifications SET telegram=? WHERE id=?').run(String(s).slice(0, 200), id),
    notifications: (n = 50) => q('SELECT * FROM notifications ORDER BY id DESC LIMIT ?').all(n),
    addEvent: (ts, title, impact, createdAt = Date.now()) => Number(q('INSERT INTO events(ts,title,impact,created_at) VALUES(?,?,?,?)').run(ts, title, impact, createdAt).lastInsertRowid),
    delEvent: (id) => q('DELETE FROM events WHERE id=?').run(id),
    events: (from, to) => q('SELECT * FROM events WHERE ts>=? AND ts<=? ORDER BY ts').all(from, to),
    lastEventEntry: () => (q('SELECT MAX(created_at) m FROM events').get() || {}).m || null,
    markEventNotified: (id) => q('UPDATE events SET notified=1 WHERE id=?').run(id),
    saveBacktest: (p, r) => Number(q('INSERT INTO backtests(ts,params,result) VALUES(?,?,?)').run(Date.now(), JSON.stringify(p), JSON.stringify(r)).lastInsertRowid),
    backtests: (n = 5) => q('SELECT id,ts,params,result FROM backtests ORDER BY id DESC LIMIT ?').all(n).map((r) => ({ id: r.id, ts: r.ts, params: JSON.parse(r.params), result: JSON.parse(r.result) })),
    logError(source, message, ts = Date.now()) { q('INSERT INTO system_errors(ts,source,message) VALUES(?,?,?)').run(ts, String(source).slice(0, 40), String(message).slice(0, 300)); q('DELETE FROM system_errors WHERE id < (SELECT MAX(id) - 500 FROM system_errors)').run(); },
    errors: (since, n = 20) => q('SELECT ts,source,message FROM system_errors WHERE ts>=? ORDER BY id DESC LIMIT ?').all(since, n),
    errorCount: (since) => q('SELECT COUNT(*) n FROM system_errors WHERE ts>=?').get(since).n,
    allDecisions: (n = 500) => q('SELECT id,candle_time,action,status,json FROM decisions ORDER BY candle_time DESC LIMIT ?').all(n).map((r) => ({ ...JSON.parse(r.json), status: r.status })),
    agentRunCount: (decisionId) => q('SELECT COUNT(*) n FROM agent_runs WHERE decision_id=?').get(decisionId).n,
    allTrades: () => q('SELECT * FROM sim_trades ORDER BY id ASC').all(),
    closedBySrc: (src) => q("SELECT * FROM sim_trades WHERE status='closed' AND src=? ORDER BY closed_at ASC").all(src),
    webhookSeen: (d) => !!q('SELECT 1 FROM webhook_events WHERE dedupe=? AND status=?').get(d, 'accepted'),
    addWebhook: (d, st, reason, payload) => q('INSERT INTO webhook_events(ts,dedupe,status,reason,payload) VALUES(?,?,?,?,?)').run(Date.now(), d, st, reason, String(payload).slice(0, 500)),
    webhooks: (n = 20) => q('SELECT ts,status,reason,payload FROM webhook_events ORDER BY id DESC LIMIT ?').all(n),
  };
}
module.exports = { open };
