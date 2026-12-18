# EUR/USD AI PRO 1.1.0-rc1 (local, single-user, simulation only)

Hebrew RTL dashboard that analyzes EUR/USD M5 candles with six rule-based agents, proposes BUY/SELL/WAIT with a risk-manager veto, and runs a server-side paper-trading engine. **Not investment advice. No broker, no real money, by design.**

Start here: `docs/INSTALL_WINDOWS.md` (Hebrew, step by step). Needs Node.js 22.13+.
Quick start: copy `.env.example` to `.env`, add `TWELVEDATA_API_KEY`, then `npm start` and open http://localhost:3000. Tests: `npm test` (72 tests). Reliability dashboard: http://localhost:3000/reliability (see below).

| Document | Contents |
|---|---|
| `docs/INSTALL_WINDOWS.md` | Windows beginner installation guide |
| `docs/API_KEYS.md` | Every key/variable, required vs optional |
| `docs/EXTERNAL_SERVICES.md` | What each outside service does, limits, failure behavior |
| `THIRD_PARTY_LICENSES.md` | License and data-terms report |

## Reliability & validation (new in 1.1)
`/reliability` shows every check as **PASSED / FAILED / INSUFFICIENT DATA / NOT TESTED**: API connection, data freshness, stored-candle integrity, comparison with an independent source (ECB reference rate via Frankfurter; coarse sanity check only), six-agent execution, in-sample backtest and **out-of-sample** results (costs included), **forward test** (paper trades opened automatically on new live data; off until you turn it on), risk/position-size compliance, database consistency, system errors (24h) and the automated test report.
- Acceptance criteria are declared constants in `lib/validation.js` (e.g. 100/30/30 minimum trades, PF >= 1.2, max drawdown <= 20%, forward test >= 14 days). They were fixed before any results and must not be tuned to pass.
- **Overall PASSED is impossible unless every required check passed, and even then it is not a statement of profitability or future reliability.** A historical backtest alone can never produce PASSED.
- Run the historical validation from the page (one provider call, up to 5,000 candles = about 17 trading days of M5, which will often be INSUFFICIENT DATA) or from a CSV: `npm run validate -- history.csv` (1,000+ candles).
- `npm run test:report` runs the automated suite and writes `data/test-report.json`, which the dashboard displays.

## Honest status
Implemented and tested (against mocks and synthetic data): six agents, decision engine, risk veto, server-side paper trading, backtester (no look-ahead), approval UI, SQLite, Telegram sender, webhook receiver (off by default), CSRF/headers, public-demo write lock; owner-only `/admin` login (`ADMIN_TOKEN`) for historical backtesting only.
**Never run against the real services in development:** Twelve Data, TradingView chart, Telegram, TradingView webhooks, Pine script. **Never tested on Windows or in a real browser.**
**Not implemented:** institutional-investor module, automated news calendar (manual entry only), multi-user accounts, any broker connection.
**No profitability is claimed or demonstrated.** The strategy has no demonstrated edge: on random-noise data it loses money after costs, and only the forward (paper) test on live data can say more.
