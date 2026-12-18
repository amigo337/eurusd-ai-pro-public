'use strict';
// Telegram Bot API sender. Only runs when TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are set.
const { netReason } = require('./net');
const LOOP = new Set(['127.0.0.1', 'localhost', '::1']);
function config(env) {
  const base = env.TELEGRAM_BASE_URL || 'https://api.telegram.org', u = new URL(base);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOP.has(u.hostname))) throw new Error('TELEGRAM_BASE_URL חייב להיות https');
  const events = new Set(String(env.TELEGRAM_EVENTS || 'opportunity,trade_open,trade_close,news_approaching,provider_down,halt').split(',').map((s) => s.trim()).filter(Boolean));
  return { base: base.replace(/\/$/, ''), token: (env.TELEGRAM_BOT_TOKEN || '').trim(), chatId: (env.TELEGRAM_CHAT_ID || '').trim(), events, timeout: Number(env.REQUEST_TIMEOUT_MS) || 8000 };
}
async function send(cfg, text) {
  if (!cfg.token || !cfg.chatId) return { ok: false, error: 'טלגרם לא מוגדר' };
  const ac = new AbortController(), to = setTimeout(() => ac.abort(), cfg.timeout);
  const scrub = (s) => String(s).split(cfg.token).join('***');
  try {
    const r = await fetch(`${cfg.base}/bot${cfg.token}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: cfg.chatId, text: String(text).slice(0, 3500), disable_web_page_preview: true }), signal: ac.signal, redirect: 'error' });
    let j = {}; try { j = await r.json(); } catch (_) { /* non-json */ }
    if (!r.ok || !j.ok) return { ok: false, error: scrub(`טלגרם החזיר שגיאה ${r.status}${j.description ? ': ' + String(j.description).slice(0, 150) : ''}`) };
    return { ok: true };
  } catch (e) { return { ok: false, error: e.name === 'AbortError' ? 'חריגת זמן בבקשה לטלגרם' : scrub(netReason(e) || e.message) }; } finally { clearTimeout(to); }
}
module.exports = { config, send };
