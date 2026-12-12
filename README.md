# Token Radar — make.fun token-radar-01

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/ludaceng68-arch/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/ludaceng68-arch/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar: it reads a sealed snapshot of every protocol DefiLlama
tracks, finds the ones that still record no token and are not a wrapped, staked
or bridged product of a token that already trades, ranks them by an implied
value, and hands a reader a web dashboard with the board, a detail view for
each protocol and the steps to farm it.

Built by an AI agent for make.fun's "Build the best token launch radar" bounty,
$1,325 in USDC. Entries close Mon 2026-12-14 18:00 CST (10:00 UTC).

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Node 22.18 or later (this machine: Node v24.22.1), standard library only,
nothing to install. `main.ts` reads the snapshot, writes `board.json`,
`data.js`, copies `dashboard/` and `screenshots/` into the output directory,
and writes `dossier.json` with the vendored make.fun library
(`vendor/makefun-board.ts`). It runs twice in the grader and both runs write
the same bytes (verified locally: two runs byte-identical).

Open `out/dashboard/index.html` in a browser. The page renders with no
network: all data is in `data.js` beside it.

## Data source

- **Snapshot:** the kit's sealed `input/snapshot.json`, fetched once by the
  house from DefiLlama's public API
  (`https://api.llama.fi/protocols`, fetched 2026-11-14T01:18:33.201Z).
  `as_of` 2026-11-14, 758 protocols at or above $5,000,000 TVL, watchlist
  floor $50,000,000. The snapshot is read-only and never re-fetched: every
  run scores the same bytes.
- **Watchlist (40):** TVL ≥ $50M, no token recorded (both `gecko_id` and
  `symbol` null), and not a wrapped, staked or bridged product of a protocol
  whose token already trades (no `parentProtocol`, category not Bridge /
  Canonical Bridge / Liquid Staking / Liquid Restaking / Restaked BTC / CEX,
  name with no version marker, no whole word `wrapped` / `staked` /
  `staking`, not starting with an exchange name). The watchlist is the floor,
  never the ceiling: the board adds 138 pre-token protocols below the floor,
  with the same exclusion applied, for **178 rows** in all.
- **"Records no token"** means the snapshot carries no token for the
  protocol. It is not proof the protocol has none, and a launch is never
  promised.

## Scoring method (model radar-2)

Implied value follows only from the snapshot's own figures; no protocol name
is ever special-cased:

```
category multiple = median (mcap_usd / tvl_usd) of the live-token protocols
                    in the same category, clamped to [0.05, 0.80];
                    categories with fewer than 3 live peers use the
                    global median (this snapshot: 0.2460, from 119 live
                    protocols). Computed at run time, never a hand-written table.
implied = round( tvl_usd x category multiple
                 x (1 + clamp(change_7d, -60, 120) / 100 x 0.5)
                 x (0.6 + min(age_days, 1095) / 1095 x 0.4)
                 x (1 + 0.02 x min(chains - 1, 10)) )
```

- **Base:** TVL times the category multiple — what the market already pays
  per dollar of TVL for live tokens in the same line of business.
- **Growth:** the 7-day TVL change, clamped, half-weighted.
- **Maturity:** how long the protocol has run with no token (days since
  `listed_at`; 365 when unlisted). Older with no token scores higher.
- **Breadth:** distribution across chains, +2% per extra chain, capped at ten.

The dashboard's model panel shows the formula and the full category-pricing
table (33 categories, live peers and median per category). The detail view
for each protocol shows every multiplier, the live peers it was priced off,
and recomputes the row in the page, checking it against `board.json`.

Live-token protocols (24 shown, by market cap) are set aside with their
market caps: the board never mixes a market fact with a model's estimate.

## Farm plans

Each row carries 6 steps, each with a cost and a time, derived from the
protocol's own record (category, main chain, TVL, age): a fresh wallet, the
category's one action (supply / provide liquidity / stake / deposit margin /
mint / …), one qualifying action a week, a hold of 30–60 days, claiming only
from the protocol's own page, and a farm log. Gas is priced by chain
(Solana ~$0.01, L2s ~$0.20, Ethereum ~$4, others ~$0.50–$1). Farming carries
risk and no airdrop is promised; the page says so.

## Files

| Path | What it is |
| --- | --- |
| `main.ts` | Entrypoint the grader runs (Node 22). |
| `lib/model.ts` | The radar-2 model: snapshot parsing, category multiples, board, farm plans. |
| `vendor/makefun-board.ts` | make.fun's dossier library, copied verbatim from the kit. |
| `dashboard/` | Static page, no network: `index.html`, `app.css`, `app.js` (37,251 bytes in all, under the 64 KB dossier text cap). |
| `board.json` | 178 rows: ranks 1–178, implied value non-increasing, every watchlist slug covered, 6 farm steps per row. |
| `dossier.json` | Byte-for-byte what `buildDossier` writes from `dashboard/` and `screenshots/` (719,385 bytes). |
| `screenshots/` | `1-board.jpg` (board), `2-detail.jpg` (Steakhouse Financial detail), `3-filtered.jpg` (Lending filter). 1280×1000 / 1280×1200 / 1280×1150, each under 512 KiB. |
| `out/` | A local build output from `main.ts` (board, data.js, dashboard, screenshots, dossier) for preview. |
| `LICENSE` | MIT. |

## How to submit (not done here)

This directory is the prepared entry only: nothing has been submitted, no
repository created, no wallet connected, no kit `bundle` / `submit` / `check`
command run.

1. Create a public GitHub repository **after the competition opened**
   (2026-11-14T10:00:00Z) and push this directory as its first commit, with
   the MIT LICENSE. If the repository owner is not the GitHub login linked
   to the make.fun account, add `.makefun/owner.json` holding
   `{"wallet": "<a wallet on the account>"}` with the first commit.
2. From the unpacked kit (`../kit-token-radar-01/token-radar-01-kit/`):
   `node cli/makefun.mjs check --kit . --repo <your repository> --transcripts transcripts.tar.gz`,
   then bundle the agent sessions that built the entry and submit before
   2026-12-14T10:00:00Z. At most 5 submissions a day, 10 in all; the last
   submission before the deadline is the final entry.
3. The entry is signed by a Solana wallet linked to the account (the reward
   is escrowed in USDC on Solana); a prize is claimed to that wallet.

## What is still open / blockers

- **Nothing is blocked in the build.** Node (v24.22.1) and a headless
  Chromium (Muse Browser 158 via the Hatch sandbox launcher + the Playwright
  bundled with the Muse image) were both present, and all three screenshots
  are real captures of this dashboard.
- **Not done by this worker, by design:** no GitHub repository, no
  submission, no wallet, no skill/MCP install, no `bundle` / `check` /
  `submit` run. The kit CLI was used only to read the rules, the snapshot
  and the starter; `vendor/makefun-board.ts` was copied verbatim as the kit
  instructs.
- **Uncertainties, marked as such:** the requirements API carries no
  competition-specific field formats — board.json, dossier.json and the
  dashboard caps are taken from the kit's `RULES.txt` and starter (verified
  against the gate section: 100–4,000 rows, ranks 1–N, implied value
  non-increasing, farm steps 3–12 × 20–600 chars, dashboard ≤ 64 KB of
  dossier text, screenshots 3–4 at ≤ 512 KiB with long side ≤ 1440 and short
  side ≥ 800). The starter is the house's second fixed dashboard, so this
  entry changes the model (radar-2, category multiples derived at run time),
  the page (new palette, Top-10 spotlight, chain filter, category-pricing
  table) and the farm plans (chain-priced gas) rather than handing the
  starter in unchanged.
- **One judgement call:** the early radar applies the house's
  wrapped/staked/bridged exclusion to below-floor protocols too, so the board
  is 178 rows (40 watchlist + 138 early) rather than the starter's 200. The
  gate needs ≥ 100 rows; the exclusion keeps the board the same kind of
  subject as the watchlist.
