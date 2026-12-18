# EUR/USD AI PRO 1.0.0-rc1 (local, single-user, simulation only)

Hebrew RTL dashboard that analyzes EUR/USD M5 candles with six rule-based agents, proposes BUY/SELL/WAIT with a risk-manager veto, and runs a server-side paper-trading engine. **Not investment advice. No broker, no real money, by design.**

Start here: `docs/INSTALL_WINDOWS.md` (Hebrew, step by step). Needs Node.js 22.13+.
Quick start: copy `.env.example` to `.env`, add `TWELVEDATA_API_KEY`, run `npm run hash-password`, then `npm start` and open http://localhost:3000. Tests: `npm test` (50 tests).

| Document | Contents |
|---|---|
| `docs/INSTALL_WINDOWS.md` | Windows beginner installation guide |
| `docs/API_KEYS.md` | Every key/variable, required vs optional |
| `docs/EXTERNAL_SERVICES.md` | What each outside service does, limits, failure behavior |
| `SECURITY_AUDIT.md` | Final security report: findings, fixes, unresolved, unverified |
| `THIRD_PARTY_LICENSES.md` | License and data-terms report |

## Honest status
Implemented and tested (against mocks and synthetic data): six agents, decision engine, risk veto, server-side paper trading, backtester (no look-ahead), approval UI, SQLite, Telegram sender, webhook receiver (off by default), login/CSRF/headers.
**Never run against the real services in development:** Twelve Data, TradingView chart, Telegram, TradingView webhooks, Pine script. **Never tested on Windows or in a real browser.**
**Not implemented:** institutional-investor module, automated news calendar (manual entry only), multi-user accounts, any broker connection.
**No profitability is claimed or demonstrated.** See `SECURITY_AUDIT.md` section 3 (N8) and the sections on what is unverified.
