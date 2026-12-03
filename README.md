# Castellan Filter

Plan the trade before you take it.

Castellan Filter scans a coin, checks **both** the long and the short side, and gives each one a verdict: **Trade**, **Wait** or **No trade**. It uses a real trader's rulebook (Trade Filter System v2), built from a live prop-firm challenge:

- **5 hard gates.** Fail any one and it's no trade. They cover liquidity, a stop at least 0.5% away, at least 3R after fees to the nearest wall, stop size × leverage of 20% or less, and no big news (CPI, Fed, jobs data) while the trade would be open.
- **5 scored checks.** You need a set number of them (default 4 of 5). They cover the day's range, a level tested 2+ times, where price sits in the day's range, daily RSI, and whether BTC agrees.
- **Sizing to your account's floor.** Size = risk ÷ stop distance. Risk is capped at half of today's room (equity minus floor) and the position at a max size. It also checks that the stop hits well before liquidation.
- **The gut call goes on the record.** Log direction, confidence, and whether it's a calm hunch or an urge before you see the result. A calm hunch with the data means normal size, a calm hunch against the data means half size, and an urge means skip.
- **Journal and scoreboard.** It tracks win rate, average R and how often the gut was right, with CSV export.

It never places trades. It's a planning tool, not financial advice.

Data by Coingecko API.

## How it works

| File | What it does |
|---|---|
| `index.html` | The page |
| `js/engine.js` | The rulebook math (walls, stops, gates, score, size). No network, easy to test |
| `js/app.js` | Gets data, draws the results, keeps the journal in your browser |
| `js/solana.js` | Builds the Solana Memo transaction for the stamps (Phantom signs it) |
| `api/cg.js` | A private relay to CoinGecko. The API key stays on the server, never in the page or this repo |

CoinGecko data used: `/coins/markets` (price, 24h range, volume, BTC's last hour), `/coins/{id}/ohlc` (4h candles over 14 days for walls and EMAs, 30m candles over 1 day for stops), `/coins/{id}/market_chart` (60 daily closes for RSI).

Add `?demo` to the address to try it with sample data and no key.

## Put it online (about 10 minutes)

**1. GitHub (stores the code)**
1. Sign in at github.com, click **+** at the top right, then **New repository**. Name it `castellan-filter`, choose **Public**, and click **Create repository**.
2. Click **uploading an existing file**. Drag in everything from this folder (`index.html`, `README.md`, `.gitignore`, and the `api` and `js` folders), then click **Commit changes**.

**2. Vercel (runs the site and keeps the key private)**
1. Go to vercel.com and choose **Sign up**, then **Continue with GitHub**. The free Hobby plan is enough.
2. Click **Add New…**, then **Project**. Pick `castellan-filter` and click **Import**.
3. Open **Environment Variables**. Add the name `COINGECKO_API_KEY` with your key as the value. **The key goes only here, never in a file.**
4. Click **Deploy**. You get a link like `castellan-filter.vercel.app`.

Changing a file on GitHub makes Vercel update the site by itself.

## Solana record

Each journal entry can be **stamped on Solana** with the Memo program: the plan (coin, side, entry, stop, target, R, score, verdict, risk and the gut call) before the trade, and the result after, which points back to the plan. The time on chain shows the plan came first. Nobody can edit it afterwards, the trader included, so the track record can be checked by anyone in the Solana explorer.

- `js/solana.js` builds the memo transaction by hand (no libraries) and Phantom signs and sends it.
- It runs on **Solana devnet** (free test SOL). In Phantom: Settings, Developer Settings, turn on Testnet Mode and pick Solana Devnet.
