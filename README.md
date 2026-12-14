# Castellan Filter

Plan the trade before you take it.

**Live app:** https://castellan-filter.vercel.app

**Demo video:** https://youtu.be/n9Jj4HWFl9g

Built for Long Tail: Analytics, Data & Media (Superteam x CoinGecko, December 2026). The project was started on Dec 3, 2026, so everything in this repo was built from Dec 3 onward.

Castellan Filter scans a coin, checks **both** the long and the short side, and gives each one a verdict: **Trade**, **Wait** or **No trade**. It uses a real trader's rulebook (Trade Filter System v2), built from a live prop-firm challenge:

- **5 hard gates.** Fail any one and it's no trade. They cover liquidity, a stop at least 0.5% away, at least 3R after fees to the nearest wall, stop size × leverage of 20% or less, and no big news (CPI, Fed, jobs data) while the trade would be open.
- **5 scored checks.** You need a set number of them (default 4 of 5). They cover the day's range, a level tested 2+ times, where price sits in the day's range, daily RSI, and whether BTC agrees.
- **Sizing to your account's floor.** Size = risk ÷ stop distance. Risk is capped at half of today's room (equity minus floor) and the position at a max size. It also checks that the stop hits well before liquidation.
- **The gut call goes on the record.** Log direction, confidence, and whether it's a calm hunch or an urge before you see the result. A calm hunch with the data means normal size, a calm hunch against the data means half size, and an urge means skip.
- **Journal and scoreboard.** It tracks win rate, average R and how often the gut was right, with CSV export.

It never places trades. It's a planning tool, not financial advice.

Data by CoinGecko API.

## Screenshots

**Scan:** both sides of HYPE checked against the five gates and five scored checks. Here both fail the 3R gate, so the verdict is No trade.

![Scan of HYPE, long and short, both No trade](screenshots/1-scan.png)

**Journal:** every plan, the gut call made before the result, the outcome, and the Solana stamps.

![Journal with win rate, average R and gut accuracy](screenshots/2-journal.png)

**Solana stamp:** a plan written to Solana devnet with the Memo program, as seen in the explorer.

![Plan memo on Solana devnet explorer](screenshots/3-stamp.png)

## Setup

You need Node.js 18 or newer.

1. `git clone https://github.com/CastellanRose/castellan-filter`
2. `cd castellan-filter`

**Try it with no key (sample data)**

3. `npx serve .`
4. Open http://localhost:3000/?demo

**Run it with live CoinGecko data**

3. `cp .env.example .env` and put your own CoinGecko API key after `COINGECKO_API_KEY=`
4. `npx vercel dev` (this runs the page and the `api/cg.js` relay together)
5. Open http://localhost:3000

**Put it online**

1. Push the repo to your GitHub, then in Vercel choose **Add New…**, **Project**, and import it.
2. Under **Environment Variables**, add `COINGECKO_API_KEY` with your key. **The key goes only here, never in a file.**
3. Click **Deploy**. Every change pushed to GitHub updates the site by itself.

## How CoinGecko API is used

All CoinGecko calls go through `api/cg.js`, a small server relay on Vercel. The API key stays on the server, never in the page or this repo, and the relay only allows the read-only paths below.

| CoinGecko endpoint | What it feeds |
|---|---|
| `/coins/markets` | Price, 24h range and 24h volume (the liquidity gate and the day-range check), plus BTC's last hour (the "does BTC agree" check) |
| `/coins/{id}/ohlc` | 4h candles over 14 days for walls, targets and the 4h EMAs; 30m candles over 1 day for stop placement |
| `/coins/{id}/market_chart` | 60 daily closes for the daily RSI check |

Every number on the scan comes from these calls, and the scan shows "Data by CoinGecko API" with a link.

## How Solana is used

Each journal entry can be **stamped on Solana** with the Memo program: the plan (coin, side, entry, stop, target, R, score, verdict, risk and the gut call) before the trade, and the result after, which points back to the plan. The time on chain shows the plan came first. Nobody can edit it afterwards, the trader included, so the track record can be checked by anyone in the Solana explorer.

- `js/solana.js` builds the memo transaction by hand (no libraries) and Phantom signs and sends it.
- It runs on **Solana devnet** (free test SOL). In Phantom: Settings, Developer Settings, turn on Testnet Mode and pick Solana Devnet.

## How it works

| File | What it does |
|---|---|
| `index.html` | The page |
| `js/engine.js` | The rulebook math (walls, stops, gates, score, size). No network, easy to test |
| `js/app.js` | Gets data, draws the results, keeps the journal in your browser |
| `js/solana.js` | Builds the Solana Memo transaction for the stamps (Phantom signs it) |
| `api/cg.js` | The private relay to CoinGecko |
| `.env.example` | The one setting the app needs, with no real key in it |
