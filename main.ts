// Token Radar (radar-2) for make.fun's token-radar-01 bounty.
//
// One sealed snapshot in, one ranked board out. The program reads the
// snapshot from /input/snapshot.json (or --input <file|dir>), scores every
// pre-token protocol, writes the ranked board to /output/board.json, writes
// the dashboard's data beside it as data.js, copies this repository's
// dashboard/ and screenshots/ to /output, and writes /output/dossier.json
// with the vendored make.fun library. Node 22, standard library only, no
// network, no install.
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
//
// The board covers every slug in the snapshot's watchlist (the floor, never
// a ceiling) and adds pre-token protocols below the floor, by TVL: the
// early rows the radar exists to find. A protocol is pre-token when its
// record carries no token at all (no market cap, no CoinGecko id, no
// symbol). Live-token protocols are kept apart and shown with the market's
// own values, never mixed into the ranked board.
//
// Implied value follows only from the snapshot's own figures:
//
//   category multiple = median (mcap_usd / tvl_usd) of the live-token
//                         protocols in the same category, clamped to
//                         [0.05, 0.80]; categories with fewer than 3 live
//                         peers use the global median. Computed at run time
//                         from the snapshot, never a hand-written table.
//   base       = tvl_usd x category multiple
//   growth     = clamp(change_7d, -60, 120) per cent
//   growthMult = 1 + (growth / 100) x GROWTH_WEIGHT
//   maturity   = 0.6 + min(age_days, 1095) / 1095 x 0.4   (age unknown: 365)
//   breadth    = 1 + 0.02 x min(chains - 1, 10)           (wider distribution)
//   implied    = max(1, round(base x growthMult x maturity x breadth))
//
// No protocol name is ever special-cased: the same function scores every
// row. The farm plan is derived from the protocol's own record (category,
// main chain, TVL, age), never from a hand-written list of names.
//
// This file also owns the contract with the scorer: where inputs come
// from, which files land in /output, the caps on those files, and a
// read-back check that what was written is what the model produced. Every
// refusal names the offending file and the limit it broke, because the
// scorer's own caps refuse the whole entry without saying which file was
// at fault. The dossier format itself lives in vendor/makefun-board.ts,
// copied verbatim from the kit.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

/** This repository's root, so dashboard/ and screenshots/ resolve beside main.ts. */
const here = fileURLToPath(new URL('.', import.meta.url));

/** The scorer's own caps: the text cap shapes the bytes, the rest refuse. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const MIN_SCREENSHOTS = 3;
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const BOARD_MIN_ROWS = 100;
const BOARD_MAX_ROWS = 4_000;
const BOARD_MAX_BYTES = 8_388_608;
const IMPLIED_MAX_USD = 100_000_000_000_000;
const FARM_MIN_STEPS = 3;
const FARM_MAX_STEPS = 12;
const FARM_MIN_CHARS = 20;
const FARM_MAX_CHARS = 600;
const DAY_MS = 86_400_000;

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, as the dashboard states them. */
interface ModelConstants {
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  multiple_floor: number;
  multiple_cap: number;
  min_peers: number;
  breadth_per_chain: number;
  breadth_max_chains: number;
}

const MODEL: ModelConstants = {
  growth_weight: 0.5,
  growth_floor: -60,
  growth_cap: 120,
  maturity_floor: 0.6,
  maturity_range: 0.4,
  maturity_days: 1095,
  unknown_age_days: 365,
  multiple_floor: 0.05,
  multiple_cap: 0.8,
  min_peers: 3,
  breadth_per_chain: 0.02,
  breadth_max_chains: 10,
};

/** The model's version label: the dashboard names it. */
const MODEL_VERSION = 'radar-2';

/** How many pre-token protocols below the watchlist floor the early radar carries, by TVL. */
const EARLY_ROWS = 160;

/** How many live-token protocols the Live token view carries, by market cap. */
const LIVE_ROWS = 24;

/** A farm step: the action, what it costs, and how long it takes. */
interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json: the ranked board's row. */
interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    category_multiple: number;
    peer_count: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    breadth_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one row; the page rebuilds the farm plan from it. */
interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  category_multiple: number;
  peer_count: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  breadth_multiplier: number;
}

/** A live-token protocol: it already trades, so the board shows the market's own value. */
interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  mcap_tvl: number | null;
}

/** One category's pricing evidence, for the dashboard's model panel. */
interface CategoryPricing {
  category: string;
  multiple: number;
  peer_count: number;
  median_raw: number;
}

/** Everything the dashboard needs: the board, the live set, and the model it runs. */
interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  global_multiple: number;
  categories: CategoryPricing[];
  rows: RadarRow[];
  live: LiveRow[];
}

/** One copied file: its name and the byte count measured while copying it. */
interface CopiedFile {
  name: string;
  bytes: number;
}

/** Why the snapshot is not one this model can score. */
class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

/**
 * Refuse the run with a named reason and a stable exit code. Exit 2 is
 * reserved for "the sealed input is not where it should be" (an operator
 * or mounting problem); exit 1 is "the entry itself broke a rule".
 */
function fail(message: string, code = 1): never {
  process.stderr.write(`token radar: ${message}\n`);
  process.exit(code);
}

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** `value` held inside [low, high]. */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** Rounded to four decimals: the precision the dashboard states multipliers at. */
function round4(value: number): number {
  return Math.round(value * 1e4) / 1e4;
}

/** The median of a sorted array, or null when empty. */
function median(sorted: number[]): number | null {
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * A whole day count from `from` to `to`, clamped at zero; null when either
 * date is absent or unparseable. Both dates are read as UTC midnights so
 * the count never depends on the timezone the grader happens to run in.
 */
function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** A whole word marking a wrapped, staked or staking product of a token that trades. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/**
 * Categories that are a wrapped, staked or bridged product of a token that
 * already trades. A protocol in one of these is never a launch candidate:
 * the token it wraps, stakes or bridges is already on the market.
 */
const WRAPPED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

/** Exchange names a protocol name must not begin with. */
const EXCHANGE_PREFIXES = [
  'Binance',
  'Coinbase',
  'Bybit',
  'Kraken',
  'Bitget',
  'OKX',
  'Bitfinex',
  'Gemini',
];

/** Whether a protocol's name marks it a wrapped, staked or versioned product of another protocol. */
function isWrappedProduct(p: SnapshotProtocol): boolean {
  if (WRAPPED_CATEGORIES.has(p.category ?? '')) return true;
  if (VERSIONED.test(p.name)) return true;
  if (WRAPPED_WORD.test(p.name)) return true;
  return EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e));
}

/** Whether a protocol records no token at all. */
function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is one the board may rank: pre-token and not a wrapped, staked or bridged product. */
function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && !isWrappedProduct(p);
}

/**
 * The category multiples, derived at run time from the snapshot's own
 * live-token protocols: for each category, the median market-cap-to-TVL
 * ratio of its live protocols, clamped to [multiple_floor, multiple_cap].
 * Categories with fewer than min_peers live protocols fall back to the
 * global median. CEX protocols never price a category: an exchange's
 * market cap says nothing about what a pre-token protocol would trade at.
 */
function categoryMultiples(
  snapshot: Snapshot,
  model: ModelConstants = MODEL,
): { byCategory: Map<string, CategoryPricing>; global: number; table: CategoryPricing[] } {
  const liveByCategory = new Map<string, number[]>();
  const liveAll: number[] = [];
  for (const p of snapshot.protocols) {
    if (isPreToken(p) || p.category === 'CEX') continue;
    if (p.mcap_usd === null || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    liveAll.push(ratio);
    const category = p.category ?? 'Other';
    const list = liveByCategory.get(category) ?? [];
    list.push(ratio);
    liveByCategory.set(category, list);
  }
  liveAll.sort((a, b) => a - b);
  const globalMedian = median(liveAll) ?? 0.25;
  const global = clamp(globalMedian, model.multiple_floor, model.multiple_cap);
  const byCategory = new Map<string, CategoryPricing>();
  const table: CategoryPricing[] = [];
  const entries = [...liveByCategory.entries()];
  entries.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  for (const [category, ratios] of entries) {
    ratios.sort((a, b) => a - b);
    const raw = median(ratios) ?? globalMedian;
    const priced = ratios.length >= model.min_peers;
    const entry: CategoryPricing = {
      category,
      multiple: priced ? clamp(raw, model.multiple_floor, model.multiple_cap) : global,
      peer_count: ratios.length,
      median_raw: round4(raw),
    };
    byCategory.set(category, entry);
    table.push(entry);
  }
  return { byCategory, global, table };
}

/** The multipliers and the implied value one protocol gets under `model`. */
function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  multiple: number,
  model: ModelConstants,
): {
  implied: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  breadthMult: number;
  age: number | null;
} {
  const age = ageDays(asOf, protocol.listed_at);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = clamp(rawGrowth, model.growth_floor, model.growth_cap);
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityShare = clamp(ageForModel, 0, model.maturity_days) / model.maturity_days;
  const maturityMult = model.maturity_floor + maturityShare * model.maturity_range;
  const extraChains = clamp(protocol.chains.length - 1, 0, model.breadth_max_chains);
  const breadthMult = 1 + extraChains * model.breadth_per_chain;
  const base = protocol.tvl_usd * multiple;
  const implied = Math.max(1, Math.round(base * growthMult * maturityMult * breadthMult));
  return { implied, growthPct, growthMult, maturityMult, breadthMult, age };
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** Slug order as a tiebreak, so every sort in the model is fully deterministic. */
function slugOrder(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * The protocols the board ranks, strongest first, with ranks 1..n. The
 * watchlist is the floor: every slug it names is ranked, even one the
 * early-radar exclusion would have kept out. Below the floor, the early
 * radar adds pre-token protocols by TVL, capped, with the house's
 * wrapped/staked/bridged exclusion applied here too, so the early rows
 * are the same kind of subject as the watchlist.
 */
function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const { byCategory, global } = categoryMultiples(snapshot, model);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || slugOrder(a.slug, b.slug))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);
  const scored = [...chosen.values()].map((p) => {
    const pricing = byCategory.get(p.category ?? 'Other');
    const priced = pricing !== undefined && pricing.peer_count >= model.min_peers;
    const multiple = priced ? pricing.multiple : global;
    const peerCount = pricing !== undefined ? pricing.peer_count : 0;
    const value = impliedValue(p, snapshot.as_of, multiple, model);
    return { p, multiple, peerCount, ...value };
  });
  scored.sort((a, b) => b.implied - a.implied || slugOrder(a.p.slug, b.p.slug));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      category_multiple: s.multiple,
      peer_count: s.peerCount,
      growth_pct: s.growthPct,
      growth_multiplier: round4(s.growthMult),
      maturity_multiplier: round4(s.maturityMult),
      breadth_multiplier: round4(s.breadthMult),
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age).map(stepText),
  }));
}

/**
 * A step as one string: its action, then its cost and time, held inside
 * the gate's 20..600 characters. A step that runs long is cut with an
 * ellipsis rather than refused; a step that runs short gains the hold
 * instruction every plan needs anyway.
 */
function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > FARM_MAX_CHARS) s = `${s.slice(0, FARM_MAX_CHARS - 4)}...`;
  if (s.length < FARM_MIN_CHARS) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** Chains where one transaction costs about twenty cents. */
const CHEAP_L2 = new Set([
  'Base',
  'Arbitrum',
  'Optimism',
  'Polygon',
  'Unichain',
  'Ink',
  'Scroll',
  'Linea',
  'Blast',
  'Mode',
  'Zora',
  'Abstract',
  'Soneium',
  'Katana',
  'Stable',
  'Tempo',
  'Arc',
  'Monad',
]);

/** Chains where one transaction costs about fifty cents. */
const CHEAP_L1 = new Set([
  'Solana',
  'BSC',
  'Binance',
  'Avalanche',
  'Tron',
  'Sui',
  'Aptos',
  'Sei',
  'Berachain',
  'Sonic',
  'Plume Mainnet',
  'BOB',
  'Corn',
  'Flare',
  'Stellar',
]);

/** What one transaction costs on a chain, in the words a farmer can budget with. */
function gasOn(chain: string): string {
  if (chain === 'Solana') return 'about $0.01 of gas';
  if (chain === 'Ethereum') return 'about $4 of gas';
  if (CHEAP_L2.has(chain)) return 'about $0.20 of gas';
  if (CHEAP_L1.has(chain)) return 'about $0.50 of gas';
  return 'about $1 of gas';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's one action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  }
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) {
    return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  }
  if (c.includes('bridge')) {
    return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  }
  if (c.includes('staking') || c.includes('restak')) {
    return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  }
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('basis')) {
    return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  }
  if (c.includes('prediction')) {
    return `Fund $${capital} and place one market position on ${name}.`;
  }
  if (c.includes('curator') || c.includes('allocator')) {
    return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  }
  if (c.includes('stable')) {
    return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  }
  if (c.includes('rwa')) {
    return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  }
  if (c.includes('insurance')) {
    return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  }
  if (c.includes('chain')) {
    return `Use ${name} on ${chain} with $${capital} of activity so the wallet is counted on its network.`;
  }
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a
 * time. The plan is derived from the protocol's own record (category,
 * chains, TVL, age), never from a hand-written list of names: a fresh
 * wallet, the category's one action, one qualifying action a week, a
 * hold long enough to span snapshots, claiming only from the protocol's
 * own page, and a farm log.
 */
function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const action = actionFor(p, capital, chain);
  const gas = gasOn(chain);
  return [
    {
      text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.',
      cost: 'nothing but the wallet',
      time: '5 minutes',
    },
    {
      text: action,
      cost: `$${capital} of capital and ${gas} for the transaction`,
      time: '15 minutes to set up',
    },
    {
      text: 'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote, and vary the size a little.',
      cost: `${gas} a week`,
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.",
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: 'Write the wallet, the dates and every transaction in a farm log, and only farm money you can afford to lose if the position drops.',
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      mcap_tvl:
        p.mcap_usd !== null && p.tvl_usd > 0 ? round4(p.mcap_usd / p.tvl_usd) : null,
    }));
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    category_multiple: row.model.category_multiple,
    peer_count: row.model.peer_count,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    breadth_multiplier: row.model.breadth_multiplier,
  };
}

/** Everything the dashboard renders, from the snapshot. */
function buildRadar(
  snapshot: Snapshot,
  model: ModelConstants = MODEL,
): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const { global, table } = categoryMultiples(snapshot, model);
  const watchlist = new Set(snapshot.watchlist);
  const early = board.filter((r) => !watchlist.has(r.slug)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    global_multiple: global,
    categories: table,
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

/** A JSON object, or null: arrays and scalars are not snapshot records. */
function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** A string field, or null when the record carries anything else. */
function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** A finite number field, or null when the record carries anything else. */
function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** A list of chain names: the string entries of an array, in order. */
function asChains(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((c): c is string => typeof c === 'string');
}

/**
 * One protocol record out of the snapshot's raw JSON. The slug, the name
 * and the TVL are the fields the model cannot score without, so a record
 * missing any of them refuses the whole snapshot by index; every other
 * field degrades to null, which the model already knows how to read.
 */
function parseProtocol(value: unknown, index: number): SnapshotProtocol {
  const p = asRecord(value);
  if (p === null) {
    throw new SnapshotError(`snapshot.json's protocol ${index} is not an object`);
  }
  const slug = asString(p.slug);
  const name = asString(p.name);
  const tvl = asNumber(p.tvl_usd);
  if (slug === null || name === null || tvl === null) {
    throw new SnapshotError(`snapshot.json's protocol ${index} lacks a slug, a name or a TVL`);
  }
  return {
    slug,
    name,
    category: asString(p.category),
    chains: asChains(p.chains),
    tvl_usd: tvl,
    change_7d: asNumber(p.change_7d),
    mcap_usd: asNumber(p.mcap_usd),
    listed_at: asString(p.listed_at),
    gecko_id: asString(p.gecko_id),
    symbol: asString(p.symbol),
  };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  const o = asRecord(raw);
  if (o === null) throw new SnapshotError('snapshot.json is not a JSON object');
  const asOf = asString(o.as_of);
  if (asOf === null || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    throw new SnapshotError('snapshot.json has no as_of date');
  }
  const source = asString(o.source);
  if (source === null) throw new SnapshotError('snapshot.json has no source');
  const floor = o.floor_usd;
  if (typeof floor !== 'number' || !Number.isSafeInteger(floor) || floor <= 0) {
    throw new SnapshotError('snapshot.json has no floor_usd');
  }
  if (!Array.isArray(o.protocols)) {
    throw new SnapshotError('snapshot.json has no protocols array');
  }
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) {
    throw new SnapshotError('snapshot.json has no watchlist of slugs');
  }
  return {
    as_of: asOf,
    source,
    floor_usd: floor,
    protocols: o.protocols.map((v, i) => parseProtocol(v, i)),
    watchlist: o.watchlist as string[],
  };
}

/**
 * Why a board is not one the gate will take, or null: row count, slug
 * uniqueness, watchlist coverage, ranks 1..n, implied value never rising
 * as rank ascends, not every row sharing one implied value, and every
 * farm plan inside the step and character caps. Checked before anything
 * is written, so a refused board never reaches /output half-formed.
 */
function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < BOARD_MIN_ROWS || board.length > BOARD_MAX_ROWS) {
    return `the board holds ${board.length} rows, outside ${BOARD_MIN_ROWS}..${BOARD_MAX_ROWS}`;
  }
  const slugs = new Set<string>();
  for (const r of board) {
    if (slugs.has(r.slug)) return `the board ranks ${r.slug} twice`;
    slugs.add(r.slug);
    if (r.name.trim() === '') return `${r.slug} has no name`;
    if (/\s/.test(r.slug) || r.slug.length < 1 || r.slug.length > 128) {
      return `${r.slug} is not a slug the gate takes`;
    }
  }
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) {
    const shown = missing.slice(0, 5).join(', ');
    return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${shown}`;
  }
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) {
    if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  }
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return `row ${i + 1} outranks row ${i} on implied value`;
    }
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
    if (r.implied_value_usd > IMPLIED_MAX_USD) {
      return `${r.slug} has implied value ${r.implied_value_usd}, over the gate's cap`;
    }
    const steps = r.farm_steps;
    if (steps.length < FARM_MIN_STEPS || steps.length > FARM_MAX_STEPS) {
      return `${r.slug} has ${steps.length} farm steps`;
    }
    for (const s of steps) {
      const trimmed = s.trim().length;
      if (trimmed < FARM_MIN_CHARS || trimmed > FARM_MAX_CHARS) {
        return `${r.slug} has a farm step of ${trimmed} characters`;
      }
    }
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}

/**
 * Read `--name <value>` or `--name=<value>` out of the arguments, falling
 * back when neither form is present. The space-separated form wins when
 * both appear, matching how the grader and the README invoke the program.
 */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

/**
 * Resolve the snapshot path: --input may name the snapshot file itself or
 * the directory holding it, and defaults to the sealed /input mount.
 */
function resolveInputFile(): string {
  const inputArg = arg('input', '/input');
  const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
  if (!existsSync(inputFile)) {
    fail(
      `no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input`,
      2,
    );
  }
  return inputFile;
}

/**
 * Resolve the output directory: --output wins, then MAKEFUN_OUTPUT_DIR,
 * then the scorer's /output. An empty or whitespace-only
 * MAKEFUN_OUTPUT_DIR means "not set", not the current directory: fall
 * back to /output rather than scattering the board wherever the process
 * happens to stand.
 */
function resolveOutputDir(): string {
  const envOut = process.env.MAKEFUN_OUTPUT_DIR?.trim();
  return arg('output', envOut === undefined || envOut === '' ? '/output' : envOut);
}

/**
 * Copy one directory's regular files into `to`, skipping names that start
 * with a dot, and return the copied files in sorted order so every later
 * message and check is deterministic regardless of filesystem order. Each
 * file is stat'ed exactly once, here, and its size travels with the
 * result: the cap checks below then need no second round of filesystem
 * calls. A missing source directory copies nothing; the caller's own
 * count checks decide whether that is fatal.
 */
function copyFiles(from: string, to: string): CopiedFile[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: CopiedFile[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    const stat = statSync(path);
    if (!stat.isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push({ name, bytes: stat.size });
  }
  return copied;
}

/**
 * Enforce the dashboard caps on the copied files: the scorer refuses an
 * over-cap dashboard wholesale, so refuse it here with the count and
 * total size that broke the cap. The sizes come from the copy pass, so
 * this check costs no extra I/O. The page also needs its three parts:
 * an index, a stylesheet and a script, or it renders as nothing.
 */
function checkDashboard(files: CopiedFile[]): void {
  if (files.length > DASHBOARD_CAPS.max_files) {
    fail(`dashboard/ holds ${files.length} files, over the ${DASHBOARD_CAPS.max_files}-file cap`);
  }
  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
  if (totalBytes > DASHBOARD_CAPS.max_bytes) {
    fail(`dashboard/ totals ${totalBytes} bytes, over the ${DASHBOARD_CAPS.max_bytes}-byte cap`);
  }
  const names = new Set(files.map((f) => f.name));
  if (!names.has('index.html')) fail('dashboard/ holds no index.html');
  if (!files.some((f) => f.name.endsWith('.css'))) fail('dashboard/ holds no .css file');
  if (!files.some((f) => f.name.endsWith('.js'))) fail('dashboard/ holds no .js file');
  for (const file of files) {
    if (!IMAGE_NAME.test(file.name)) {
      fail(`dashboard/${file.name}: a name is letters, digits and . _ -, 1 to 128 characters`);
    }
    if (file.bytes === 0) {
      fail(`dashboard/${file.name} is empty`);
    }
  }
}

/**
 * Enforce the screenshot contract on the copied images: at least the
 * board, a detail view and a filtered view; at most the scorer's cap;
 * names the scorer accepts; and each file within the per-image byte cap,
 * refused here with its name and size instead of by the scorer without
 * either.
 */
function checkScreenshots(shots: CopiedFile[]): void {
  if (shots.length < MIN_SCREENSHOTS) {
    fail(
      `screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view`,
    );
  }
  if (shots.length > SCREENSHOT_CAPS.max) {
    fail(`screenshots/ holds ${shots.length} images, over the ${SCREENSHOT_CAPS.max}-image cap`);
  }
  for (const shot of shots) {
    if (!IMAGE_NAME.test(shot.name)) {
      fail(`screenshots/${shot.name}: a name is letters, digits and . _ -, 1 to 128 characters`);
    }
    if (shot.bytes > SCREENSHOT_CAPS.max_bytes) {
      fail(
        `screenshots/${shot.name} is ${shot.bytes} bytes, over the ${SCREENSHOT_CAPS.max_bytes}-byte cap`,
      );
    }
    if (shot.bytes === 0) {
      fail(`screenshots/${shot.name} is empty`);
    }
  }
}

/**
 * Read the written board back before claiming success: a short write or a
 * truncated file must fail loudly here, not surface as a silently smaller
 * board. The row count and the first and last ranks must match the model,
 * and the file must sit inside the gate's byte cap.
 */
function checkWrittenBoard(out: string, expectedRows: number): void {
  const path = join(out, 'board.json');
  const bytes = statSync(path).size;
  if (bytes > BOARD_MAX_BYTES) {
    fail(`board.json is ${bytes} bytes, over the ${BOARD_MAX_BYTES}-byte cap`);
  }
  const written = JSON.parse(readFileSync(path, 'utf8')) as {
    rows?: Array<{ rank?: unknown }>;
  };
  if (!Array.isArray(written.rows) || written.rows.length !== expectedRows) {
    fail(
      `board.json read back ${Array.isArray(written.rows) ? written.rows.length : 'no'} rows, wrote ${expectedRows}`,
    );
  }
  if (expectedRows > 0) {
    const first = written.rows[0]?.rank;
    const last = written.rows[written.rows.length - 1]?.rank;
    if (first !== 1 || last !== expectedRows) {
      fail(`board.json ranks run ${String(first)}..${String(last)}, wrote 1..${expectedRows}`);
    }
  }
}

/**
 * The dossier is the scorer's index of /output; an absent, empty or
 * unparseable dossier fails the entry even when every other file is
 * right, so confirm it landed as real JSON before reporting success.
 */
function checkWrittenDossier(out: string): void {
  const path = join(out, 'dossier.json');
  if (!existsSync(path) || statSync(path).size === 0) {
    fail('dossier.json is missing or empty after writing');
  }
  try {
    JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    fail('dossier.json does not parse as JSON after writing');
  }
}

/**
 * data.js carries the dashboard's copy of the radar; an empty or
 * truncated script would leave the dashboard blank while board.json
 * still looked correct, so it is read back on its own: the assignment
 * must parse as JSON, and its row count and board_size must agree with
 * the board that was written beside it. A dashboard that disagrees with
 * board.json is worse than no dashboard, because the judge reads both.
 */
function checkWrittenDataScript(out: string, expectedRows: number): void {
  const path = join(out, 'data.js');
  if (!existsSync(path) || statSync(path).size === 0) {
    fail('data.js is missing or empty after writing');
  }
  const text = readFileSync(path, 'utf8').trim();
  const prefix = 'window.RADAR=';
  if (!text.startsWith(prefix) || !text.endsWith(';')) {
    fail('data.js does not hold the window.RADAR assignment the dashboard reads');
  }
  let radar: { rows?: unknown; board_size?: unknown; live?: unknown; categories?: unknown };
  try {
    radar = JSON.parse(text.slice(prefix.length, -1)) as typeof radar;
  } catch {
    fail('data.js does not parse as JSON after writing');
  }
  if (!Array.isArray(radar!.rows) || radar!.rows.length !== expectedRows) {
    fail(
      `data.js read back ${Array.isArray(radar!.rows) ? radar!.rows.length : 'no'} rows, wrote ${expectedRows}`,
    );
  }
  if (radar!.board_size !== expectedRows) {
    fail(`data.js board_size is ${String(radar!.board_size)}, wrote ${expectedRows}`);
  }
  if (!Array.isArray(radar!.live) || !Array.isArray(radar!.categories)) {
    fail('data.js is missing its live-token rows or its category pricing table');
  }
}

/** The pixel size a JPEG header states, or null when no frame header is found. */
function jpegSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = bytes.readUInt16BE(at + 2);
    if (length < 2 || at + 2 + length > bytes.length) return null;
    const isFrame =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (length < 7) return null;
      return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    }
    at += 2 + length;
  }
  return null;
}

/** The pixel size a PNG header states, or null when the signature or IHDR is wrong. */
function pngSize(bytes: Buffer): { width: number; height: number } | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24) return null;
  for (let i = 0; i < signature.length; i++) {
    if (bytes[i] !== signature[i]) return null;
  }
  if (bytes.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/**
 * The screenshots as images, not just as files: each must be a whole JPEG
 * or PNG whose header agrees with its name, with the long side at most
 * 1440 and the short side at least 800, which is the gate's own shape.
 * A renamed text file or a thumbnail passes the byte caps and fails here,
 * named, instead of failing the entry unnamed in the scorer.
 */
function checkScreenshotImages(out: string, shots: CopiedFile[]): void {
  for (const shot of shots) {
    const bytes = readFileSync(join(out, 'screenshots', shot.name));
    const lower = shot.name.toLowerCase();
    let size: { width: number; height: number } | null = null;
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) size = jpegSize(bytes);
    else if (lower.endsWith('.png')) size = pngSize(bytes);
    else fail(`screenshots/${shot.name}: a screenshot is a .jpg or a .png`);
    if (size === null) {
      fail(`screenshots/${shot.name} is not a whole image its name claims`);
    }
    const longSide = Math.max(size!.width, size!.height);
    const shortSide = Math.min(size!.width, size!.height);
    if (longSide > 1440) {
      fail(`screenshots/${shot.name} is ${size!.width}x${size!.height}, long side over 1440`);
    }
    if (shortSide < 800) {
      fail(`screenshots/${shot.name} is ${size!.width}x${size!.height}, short side under 800`);
    }
  }
}

/** Address shapes the gate refuses in a dashboard: attributes, styles and imports. */
const NETWORK_PATTERNS: Array<{ pattern: RegExp; what: string }> = [
  { pattern: /(?:href|src)\s*=\s*["']https?:\/\//i, what: 'an HTML attribute' },
  { pattern: /url\(\s*["']?https?:\/\//i, what: 'a CSS url()' },
  { pattern: /@import\s+(?:url\()?\s*["']https?:\/\//i, what: 'a CSS @import' },
  { pattern: /\bfrom\s+["']https?:\/\//, what: 'a JavaScript import' },
  { pattern: /\bimport\s*\(\s*["']https?:\/\//, what: 'a dynamic import' },
  { pattern: /\brequire\(\s*["']https?:\/\//, what: 'a require()' },
];

/**
 * The dashboard renders with no network. Visible text may carry a URL,
 * but no attribute, stylesheet or import may name one: the scorer
 * refuses the first offending file, so name it here first, with the
 * shape that offended, while the fix is still a one-line edit.
 */
function checkDashboardOffline(out: string, files: CopiedFile[]): void {
  for (const file of files) {
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.html') && !lower.endsWith('.css') && !lower.endsWith('.js')) continue;
    const text = readFileSync(join(out, 'dashboard', file.name), 'utf8');
    for (const { pattern, what } of NETWORK_PATTERNS) {
      if (pattern.test(text)) {
        fail(`dashboard/${file.name} names a network address in ${what}`);
      }
    }
  }
}

/**
 * The whole output, counted: board, data, dossier, the dashboard's files
 * and the screenshots. Every expected file must exist and be non-empty
 * after the dossier is written, so a copy that silently dropped a file
 * fails here rather than in the scorer's dossier comparison.
 */
function checkOutputManifest(out: string, dashboard: CopiedFile[], shots: CopiedFile[]): void {
  const expected: string[] = ['board.json', 'data.js', 'dossier.json'];
  for (const file of dashboard) expected.push(join('dashboard', file.name));
  for (const shot of shots) expected.push(join('screenshots', shot.name));
  for (const name of expected) {
    const path = join(out, name);
    if (!existsSync(path)) fail(`${name} is missing from the output after writing`);
    if (statSync(path).size === 0) fail(`${name} is empty in the output after writing`);
  }
}

function main(): void {
  const inputFile = resolveInputFile();
  const out = resolveOutputDir();
  let snapshot: Snapshot;
  try {
    snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
  } catch (error) {
    if (error instanceof SnapshotError) fail(error.message, 2);
    throw error;
  }
  const { board, radar } = buildRadar(snapshot);
  const issue = boardIssue(board, snapshot);
  if (issue !== null) {
    fail(`the model wrote a board the gate refuses: ${issue}`);
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
  writeFileSync(join(out, 'data.js'), dataScript(radar));
  const dashboardFiles = copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
  const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
  checkDashboard(dashboardFiles);
  checkScreenshots(shots);
  // The dossier is written last: the scorer rebuilds it from this /output
  // and compares bytes, so every other output file must already be final.
  writeFileSync(
    join(out, 'dossier.json'),
    buildDossier(out, {
      text_max_bytes: TEXT_MAX_BYTES,
      screenshots: SCREENSHOT_CAPS,
      dashboard: DASHBOARD_CAPS,
    }),
  );
  checkWrittenBoard(out, board.length);
  checkWrittenDataScript(out, board.length);
  checkWrittenDossier(out);
  checkScreenshotImages(out, shots);
  checkDashboardOffline(out, dashboardFiles);
  checkOutputManifest(out, dashboardFiles, shots);
  process.stdout.write(
    `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${radar.early_size} early, ${radar.live_size} live set aside)\n` +
      `token radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')} (${dashboardFiles.length} files), ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}\n`,
  );
}

main();
