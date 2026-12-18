# Third-party licenses and terms (EUR/USD AI PRO 1.1.0-rc1)

Audit date: 2026-11-20. Engineering inventory, **not legal advice**, and not a certification that the project is copyright-free. **Not verified** = could not be confirmed here.

## 1. Code dependencies
| Item | License | Status |
|---|---|---|
| npm packages | none (0 dependencies, 0 devDependencies, no lockfile) | Verified from `package.json` |
| Node.js runtime (not bundled; needs 22.13+) | MIT with bundled third-party components under their own licenses | **Not verified** in this audit |
| SQLite (inside Node via `node:sqlite`) | Public domain per the SQLite project | **Not verified** in this audit; not redistributed by this project |

Only Node built-ins are used (`http`, `fs`, `path`, `crypto`, `node:sqlite`, `node:test`, global `fetch`). No third-party source code is copied into the repository.

## 2. Services used at runtime (not bundled or redistributed)
| Service | Published terms (checked 2026-11-20) | Obligations / risk |
|---|---|---|
| **TradingView widget** (`tv.js`, `FX:EURUSD`) | Attribution must remain clearly visible on charts used outside tradingview.com and must not be altered or removed. Widgets are free with default branding; no data API; data cannot be exported; Pine scripts/strategies cannot be added to widgets | Do not hide the branding; do not scrape/re-export chart data. The chart never feeds the analysis. TradingView's separate "Advanced Charts" library is **not used**. **Not verified:** that the legacy `tv.js` loader remains supported (TradingView documents a newer Web Component format and says existing embeds keep working). Review https://www.tradingview.com/policies/ before any non-personal use |
| **Twelve Data API** | Free **Basic** plan: individuals, personal and non-commercial use; display/redistribution limited to internal personal use; Basic/Grow users may not display or redistribute data to third parties; Business plans add external display rights; about 800 requests/day. The pricing page also calls Basic "internal non-display usage only" | **Single-user personal tool only.** Do not let others see prices, and do not use commercially, without the right plan and written confirmation. **Not verified:** whether showing the price on your own personal dashboard fits the "non-display" wording; ask Twelve Data support |
| **Telegram Bot API** | Telegram Bot terms apply | Personal notification bot; review Telegram's terms if used beyond personal use. **Not verified** in detail |
| **Frankfurter / ECB reference rates** (`api.frankfurter.dev`, optional cross-check) | **Not verified.** Terms and attribution requirements were not checked against the live service | Used only as a sanity check, no redistribution or display of its data beyond the rate shown on the local reliability page. Review its terms or set `CROSSCHECK_ENABLED=0` |
| **TradingView alerts/webhooks** (optional) | Per TradingView's docs, webhook alerts need a paid plan and standard ports | **Not verified**; check your plan |

## 3. Assets
| Type | Finding |
|---|---|
| Images, logos, icons, SVG files | **None shipped.** The equity chart is drawn by code (inline SVG polyline) |
| Fonts | **No font files shipped or downloaded.** CSS lists `Heebo`, `Segoe UI`, `Arial` only as fallbacks used if already installed on the user's device. If you later load Heebo from a font service, check its license (believed SIL OFL, **not verified**) and privacy terms |
| Symbols (⏸ ▶ ⚠ ✓ ✗) | Unicode characters rendered by the OS. Nothing bundled |
| Design/text | Written for this project; no third-party template or kit |

## 4. The project's own code
- Written by an AI assistant (Claude) at the owner's request. **No LICENSE file has been chosen: choose one before sharing.** Copyright status/ownership of AI-assisted output varies by jurisdiction and by the provider's terms; check Anthropic's terms and take legal advice before selling or publishing.
- **No originality/plagiarism scan was run.** The code is standard (HTTP server, scrypt, indicators such as EMA/ATR/RSI, SQLite access), but that is a judgement, not a scan. Indicator formulas (EMA, ATR, RSI) are standard public methods.
- `pine/eurusd_m5_setup_detector.pine` is original and uses only TradingView built-ins. Publishing a script on TradingView is subject to their house rules. It was **not compiled** on TradingView.

## 5. Data sources named but NOT implemented
CFTC COT and SEC 13F (US government public data; check reuse notices; would need labeling as delayed). News/economic calendars: do **not** scrape sites such as Forex Factory; use a licensed API and read its redistribution terms.

## 6. Required actions before any wider use
1. Keep TradingView branding visible. 2. Keep use single-user while on Twelve Data Basic. 3. Add a LICENSE. 4. Re-run this inventory when any dependency, font, image, or data source is added.
