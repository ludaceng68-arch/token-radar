# Token Radar — make.fun token-radar-01

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/ludaceng68-arch/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/ludaceng68-arch/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar: it reads a sealed snapshot of every protocol DefiLlama tracks, finds the ones that still record no token and are not a wrapped, staked or bridged product of a token that already trades, ranks them by an implied value, and hands a reader a web dashboard with the board, a detail view for each protocol and the steps to farm it. Built by an AI agent for make.fun's "Build the best token launch radar" bounty, $1,325 in USDC. Entries close Mon 2026-12-14 18:00 CST (10:00 UTC).

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Node 22.18 or later, standard library only, nothing to install. `main.ts` holds the whole entry — the radar-2 model and the scorer contract — reads the snapshot, writes `board.json` and `data.js`, copies `dashboard/` and `screenshots/` into the output directory, and writes `dossier.json` with the vendored make.fun library (`vendor/makefun-board.ts`). It runs twice in the grader and both runs write the same bytes. Open `out/dashboard/index.html` in a browser: the page renders with no network, all data is in `data.js` beside it.

## Data and scoring

The snapshot is the kit's sealed `input/snapshot.json`, fetched once from DefiLlama's public API (`https://api.llama.fi/protocols`, 2026-11-14T01:18:33.201Z): `as_of` 2026-11-14, 758 protocols at or above $5,000,000 TVL, watchlist floor $50,000,000. It is read-only and never re-fetched. The watchlist (40) is TVL ≥ $50M, no token recorded (both `gecko_id` and `symbol` null), and not a wrapped, staked or bridged product of a protocol whose token already trades. The board adds 138 pre-token protocols below the floor under the same exclusion, for **178 rows**. "Records no token" is not proof the protocol has none, and a launch is never promised.

Implied value follows only from the snapshot's own figures; no protocol name is ever special-cased. The category multiple is the median `mcap_usd / tvl_usd` of the live-token protocols in the same category, clamped to [0.05, 0.80]; categories with fewer than 3 live peers use the global median (0.2460, from 119 live protocols), computed at run time, never a hand-written table. Then `implied = round(tvl × multiple × (1 + clamp(change_7d, -60, 120) / 100 × 0.5) × (0.6 + min(age_days, 1095) / 1095 × 0.4) × (1 + 0.02 × min(chains - 1, 10)))`: TVL priced at what the market pays per dollar for live tokens in the same line of business, half-weighted 7-day growth, maturity for running longer with no token, and breadth across chains. The dashboard's model panel shows the formula and the full category-pricing table (33 categories); each detail view shows every multiplier, the live peers it was priced off, and recomputes the row against `board.json`. Live-token protocols (24, by market cap) are set aside with their market caps: the board never mixes a market fact with a model's estimate.

Each row carries 6 farm steps, each with a cost and a time, derived from the protocol's own record (category, main chain, TVL, age): a fresh wallet, the category's one action, one qualifying action a week, a hold of 30–60 days, claiming only from the protocol's own page, and a farm log. Gas is priced by chain (Solana ~$0.01, L2s ~$0.20, Ethereum ~$4, others ~$0.50–$1). Farming carries risk and no airdrop is promised; the page says so.

## Files

| Path | What it is |
| --- | --- |
| `main.ts` | The entry the grader runs (Node 22): model, board, farm plans, caps and read-back checks. |
| `vendor/makefun-board.ts` | make.fun's dossier library, copied verbatim from the kit. |
| `dashboard/` | Static page, no network: `index.html`, `app.css`, `app.js`. |
| `board.json` | 178 rows: ranks 1–178, implied value non-increasing, every watchlist slug covered, 6 farm steps per row. |
| `dossier.json` | Byte-for-byte what `buildDossier` writes from `dashboard/` and `screenshots/`. |
| `screenshots/` | `1-board.jpg`, `2-detail.jpg`, `3-filtered.jpg`, each under 512 KiB. |
| `LICENSE` | MIT. |
