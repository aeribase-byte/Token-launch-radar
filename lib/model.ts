// Token Launch Radar — model "fitted peer pricing" (radar-3).
//
// One sealed snapshot in, one ranked board out. The board covers every slug on the snapshot's
// watchlist (the floor, never the ceiling) and adds the strongest pre-token protocols below the
// floor: the early rows a radar exists to find. Protocols whose token already trades are kept
// apart as the live set and are never ranked by the model — the market already prices them.
//
// Implied value is fitted from the market's own pricing of the live peers, using only the
// snapshot's figures. On the live-token protocols, fit in log space with slope held at 1:
//
//   multiple     = geometric mean of mcap/tvl over the category's live peers (at least 8),
//                  else over a wider family of related categories, else over all live peers;
//                  each scoped multiple is shrunk toward the global one by n/(n+8).
//   base         = tvl_usd x multiple                 (the peers' own price for this size)
//   growthMult   = 1 + (clamp(change_7d, -60, 120) / 100) x 0.5     (unreported growth: 0)
//   maturityMult = 0.6 + (min(age_days, 1095) / 1095) x 0.4          (unknown age: 365 days)
//   implied      = max(1, round(base x growthMult x maturityMult)), with the effective
//                  multiple implied/tvl held inside a 0.01x–5x guard band.
//
// The fit is tested the honest way: leave-one-out on the live set (see validateModel), and the
// result is printed on the dashboard. No protocol name is ever special-cased: one function
// scores every row, and each row carries its effective multiple and peer count for audit. Age
// is the days the protocol has run with no token recorded, from listed_at to as_of.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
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
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, stated in the dashboard so a reader can re-run the pricing by hand. */
export interface ModelConstants {
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  min_peers: number;
}

export const MODEL: ModelConstants = {
  growth_weight: 0.5,
  growth_floor: -60,
  growth_cap: 120,
  maturity_floor: 0.6,
  maturity_range: 0.4,
  maturity_days: 1095,
  unknown_age_days: 365,
  min_peers: 8,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-3';

/** How many pre-token protocols below the watchlist floor the early radar carries, by TVL. */
export const EARLY_ROWS = 220;

/** How many live-token protocols the live view carries, by market cap. */
export const LIVE_ROWS = 30;

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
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
  watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  model: {
    peer_multiple: number;
    peer_count: number;
    peer_scope: string;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's view of one board row, farm plan included so page and board always agree. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  implied_value_usd: number;
  peer_multiple: number;
  peer_count: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  farm_steps: string[];
}

/** A live-token protocol: it already trades, so the board shows the market's own value. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  mcap_tvl: number | null;
  change_7d: number | null;
}

/** How the peer model scores against the live set it was priced from, leave-one-out. */
export interface Validation {
  peers_tested: number;
  median_error_pct: number;
  median_factor: number;
  within_2x_share: number;
}

/** Every protocol in the snapshot accounted for: ranked, live, or set aside with a reason. */
export interface Accounting {
  total: number;
  ranked: number;
  live_total: number;
  live_shown: number;
  set_aside_versioned: number;
  set_aside_cex: number;
  set_aside_below_cut: number;
}

/** One category's record: how many of its protocols already trade a token, how many do not. */
export interface CategoryStat {
  live: number;
  pre_token: number;
}

/** Everything the dashboard needs: the board, the live set, and the model it runs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  global_multiple: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  validation: Validation;
  accounting: Accounting;
  categories: Record<string, CategoryStat>;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol is one the board may rank: pre-token, not an exchange, not a versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Category families: categories close enough to share a peer multiple when one is thin. */
const FAMILIES: Record<string, string[]> = {
  lending: ['Lending', 'CDP', 'Collateralized Debt Position'],
  dex: ['Dexs', 'Derivatives', 'Perpetuals', 'Options'],
  staking: ['Liquid Staking', 'Liquid Restaking', 'Restaking'],
  bridge: ['Bridge', 'Canonical Bridge', 'Cross Chain Bridge', 'Cross-chain Bridge'],
  yield: ['Yield', 'Yield Aggregator', 'Leveraged Farming', 'Risk Curators', 'Onchain Capital Allocator'],
  rwa: ['RWA', 'RWA Lending'],
};

function familyOf(category: string | null): string[] | null {
  if (category === null) return null;
  for (const members of Object.values(FAMILIES)) if (members.includes(category)) return members;
  return null;
}

/** One log-log fit over live peers: log(mcap) = intercept + slope x log(tvl). */
export interface PeerFit {
  intercept: number;
  slope: number;
  count: number;
}

/**
 * The peer fit: slope fixed at 1, intercept fitted in log space — the geometric-mean
 * market-cap/TVL of the peer set. A free slope was tried and rejected: on thin, skewed
 * categories it comes back near-flat, which prices a category's largest protocol below its
 * smallest (a $2.7B curator at a $40M value). With slope 1 the fit is a multiple, the
 * intercept is fitted from the peers' own record, and shrinkage (below) steadies thin sets.
 */
function fitOls(points: { tvl: number; mcap: number }[]): PeerFit {
  const n = points.length;
  if (n === 0) return { intercept: Math.log(0.17), slope: 1, count: 0 };
  const meanLogRatio = points.reduce((a, p) => a + (Math.log(p.mcap) - Math.log(p.tvl)), 0) / n;
  return { intercept: meanLogRatio, slope: 1, count: n };
}

/** The peer-pricing fits: one per category, one global, plus the global median ratio. */
export interface PeerTable {
  byCategory: Map<string, PeerFit>;
  byCategoryPoints: Map<string, { tvl: number; mcap: number }[]>;
  global: PeerFit;
  globalMultiple: number;
}

export function buildPeerTable(snapshot: Snapshot): PeerTable {
  const points = new Map<string, { tvl: number; mcap: number }[]>();
  const all: { tvl: number; mcap: number }[] = [];
  const ratios: number[] = [];
  for (const p of snapshot.protocols) {
    if (isPreToken(p) || p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const point = { tvl: p.tvl_usd, mcap: p.mcap_usd };
    all.push(point);
    ratios.push(p.mcap_usd / p.tvl_usd);
    const key = p.category ?? '';
    if (!points.has(key)) points.set(key, []);
    points.get(key)!.push(point);
  }
  const byCategory = new Map<string, PeerFit>();
  for (const [key, pts] of points) byCategory.set(key, fitOls(pts));
  const globalFit = fitOls(all);
  // The dashboard's global multiple is the model's own global fit (the geometric mean),
  // not a second statistic computed a different way.
  return { byCategory, byCategoryPoints: points, global: globalFit, globalMultiple: Math.exp(globalFit.intercept) };
}

/** Shrinkage weight: a scoped fit is blended with the global fit, n/(n+8) on its own fit. */
const SHRINK_K = 8;

function fitBase(fit: PeerFit, tvl: number): number {
  return Math.exp(fit.intercept + fit.slope * Math.log(tvl));
}

/** The fitted base value one protocol gets from its peers, and where the fit came from. */
export function fittedBaseFor(p: SnapshotProtocol, peers: PeerTable, model: ModelConstants): { base: number; count: number; scope: string } {
  const globalBase = fitBase(peers.global, p.tvl_usd);
  const shrink = (scopedBase: number, n: number): number => {
    const w = n / (n + SHRINK_K);
    return Math.exp(w * Math.log(scopedBase) + (1 - w) * Math.log(globalBase));
  };
  const own = p.category === null ? undefined : peers.byCategory.get(p.category);
  if (own !== undefined && own.count >= model.min_peers) {
    return { base: shrink(fitBase(own, p.tvl_usd), own.count), count: own.count, scope: `category ${p.category}` };
  }
  const family = familyOf(p.category);
  if (family !== null) {
    const pooled: { tvl: number; mcap: number }[] = [];
    for (const member of family) {
      const pts = peers.byCategoryPoints.get(member);
      if (pts !== undefined) pooled.push(...pts);
    }
    if (pooled.length >= model.min_peers) {
      const fit = fitOls(pooled);
      return { base: shrink(fitBase(fit, p.tvl_usd), fit.count), count: fit.count, scope: 'category family' };
    }
  }
  return { base: globalBase, count: peers.global.count, scope: 'all live-token protocols' };
}

/** The multipliers and the implied value one protocol gets under `model`. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
  peers: PeerTable,
): { implied: number; peerMultiple: number; peerCount: number; peerScope: string; growthPct: number; growthMult: number; maturityMult: number; age: number | null } {
  const age = ageDays(asOf, protocol.listed_at);
  const fitted = fittedBaseFor(protocol, peers, model);
  // Guard band on the effective multiple: an extreme fit (a bridge wrapper trading at several
  // times its TVL, a staking receipt at a few cents on the dollar) must not price a pre-token
  // protocol at an absurd multiple of its own TVL. The band is wide — it binds only on
  // outliers — and the clamped multiple is the one the row reports.
  const rawMultiple = fitted.base / protocol.tvl_usd;
  const multiple = Math.min(5, Math.max(0.01, rawMultiple));
  const base = protocol.tvl_usd * multiple;
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, finite(protocol.change_7d, 0)));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult = model.maturity_floor + (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  const implied = Math.max(1, Math.round(base * growthMult * maturityMult));
  return { implied, peerMultiple: multiple, peerCount: fitted.count, peerScope: fitted.scope, growthPct, growthMult, maturityMult, age };
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  if (p.tvl_usd >= 10_000_000) return 75;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's core farming action, in words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain}, then borrow a small amount against it so both sides of the market see your wallet`;
  if (c.includes('dex') || c.includes('derivative') || c.includes('perpetual')) return `Trade and provide $${capital} of liquidity in ${name}'s main market on ${chain}, keeping a hedged position open`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC through ${name} to ${chain} and put the bridged funds to work in one app on the far side`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and hold the liquid receipt token in the same wallet`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('yield')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the vault shares in the wallet that deposited them`;
  if (c.includes('prediction')) return `Fund $${capital} on ${name} and hold one position in an active market until it settles`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain} and hold it unspent`;
  if (c.includes('rwa')) return `Mint $${capital} of ${name}'s yield asset on ${chain} and hold it past the next yield distribution`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active`;
  if (c.includes('nft')) return `List or lend against one NFT through ${name} on ${chain} with $${capital} of supporting liquidity`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open and untouched`;
}

/**
 * A protocol's farm plan: seven steps, each an action with a cost and a time, derived from the
 * protocol's own record (category, first chain, TVL tier, age) — never a hand-written name list.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = capital >= 150 ? 8 : 4;
  const steps = [
    `Set up one fresh wallet for ${p.name} alone and fund it with $${capital + 25} on ${chain}; a dedicated wallet keeps the farm readable and limits blast radius. Cost: under $3 of gas to fund. Time: 10 minutes.`,
    `${actionFor(p, capital, chain)}. Cost: $${capital} of capital plus about $${gas} of gas. Time: 15 minutes to set up.`,
    `Repeat one small qualifying action every week — a top-up, a swap, a borrow or a vote inside ${p.name} — so the wallet shows steady use, not a single spike. Cost: about $2 of gas a week. Time: 10 minutes a week.`,
    `Hold the position for at least ${hold} days without withdrawing, so the activity survives more than one activity snapshot the protocol might score from. Cost: the $${capital} stays deployed. Time: ${hold} days.`,
    `Check ${p.name}'s own points, rewards or governance page once a week and follow only the links that page itself publishes; never pay a third party to "unlock" a claim. Cost: nothing to check. Time: 5 minutes a week.`,
    `Keep a farm log for this wallet: dates, transaction hashes, amounts and screenshots of the position, so eligibility can be proven or the position unwound cleanly. Cost: nothing but the log. Time: 5 minutes a week.`,
    `When a token or claim is announced, claim only from the announcement on ${p.name}'s official channel, verify the contract address twice, and claim within the first week. Cost: claim gas only, about $2. Time: 20 minutes.`,
  ];
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s));
}

function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const peers = buildPeerTable(snapshot);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => ({ p, ...impliedValue(p, snapshot.as_of, model, peers) }));
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  const watch = new Set(snapshot.watchlist);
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
    token_status: 'pre-token' as const,
    watchlist: watch.has(s.p.slug),
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      peer_multiple: round4(s.peerMultiple),
      peer_count: s.peerCount,
      peer_scope: s.peerScope,
      growth_pct: s.growthPct,
      growth_multiplier: round4(s.growthMult),
      maturity_multiplier: round4(s.maturityMult),
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age),
  }));
}

/** The live-token protocols, by market cap, for the dashboard's live view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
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
      mcap_tvl: p.mcap_usd !== null && p.tvl_usd > 0 ? round4(p.mcap_usd / p.tvl_usd) : null,
      change_7d: p.change_7d,
    }));
}

/** A board row's form for data.js: everything the page renders, farm plan included. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    listed_at: row.listed_at,
    age_days: row.age_days,
    watchlist: row.watchlist,
    implied_value_usd: row.implied_value_usd,
    peer_multiple: row.model.peer_multiple,
    peer_count: row.model.peer_count,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    farm_steps: row.farm_steps,
  };
}

/**
 * Leave-one-out validation of the peer model on the live set: price each live-token protocol
 * from the OTHER live protocols in its category (its own ratio left out), then compare the
 * price with the market cap the market actually gives it. A model that cannot price the
 * protocols whose tokens exist has no business pricing the ones whose tokens do not.
 */
export function validateModel(snapshot: Snapshot, model: ModelConstants = MODEL): Validation {
  const live = snapshot.protocols.filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const errors: number[] = [];
  const factors: number[] = [];
  let within = 0;
  for (const p of live) {
    const rest = { ...snapshot, protocols: snapshot.protocols.filter((q) => q.slug !== p.slug) };
    const fitted = fittedBaseFor(p, buildPeerTable(rest), model);
    const multiple = Math.min(5, Math.max(0.01, fitted.base / p.tvl_usd));
    // Validate the fitted peer value itself. The board's growth and maturity multipliers are
    // forward adjustments for a launch that has not happened; they are not pricing terms and
    // are not part of what the live set can test.
    const predicted = p.tvl_usd * multiple;
    const ratio = predicted / p.mcap_usd!;
    errors.push(Math.abs(1 - ratio) * 100);
    factors.push(Math.max(ratio, 1 / ratio));
    if (ratio >= 0.5 && ratio <= 2) within++;
  }
  errors.sort((a, b) => a - b);
  factors.sort((a, b) => a - b);
  return {
    peers_tested: live.length,
    median_error_pct: Math.round(errors[Math.floor(errors.length / 2)] ?? 0),
    median_factor: Math.round((factors[Math.floor(factors.length / 2)] ?? 0) * 100) / 100,
    within_2x_share: live.length === 0 ? 0 : Math.round((within / live.length) * 1000) / 10,
  };
}

/** Every protocol accounted for, and each category's live/pre-token split. */
export function accountFor(snapshot: Snapshot, board: BoardRow[]): { accounting: Accounting; categories: Record<string, CategoryStat> } {
  const ranked = new Set(board.map((r) => r.slug));
  const liveAll = snapshot.protocols.filter((p) => !isPreToken(p));
  let versioned = 0;
  let cex = 0;
  let below = 0;
  for (const p of snapshot.protocols) {
    if (ranked.has(p.slug) || !isPreToken(p)) continue;
    if (VERSIONED.test(p.name)) versioned++;
    else if (p.category === 'CEX') cex++;
    else below++;
  }
  const categories: Record<string, CategoryStat> = {};
  for (const p of snapshot.protocols) {
    const key = p.category ?? 'Uncategorised';
    if (categories[key] === undefined) categories[key] = { live: 0, pre_token: 0 };
    if (isPreToken(p)) categories[key]!.pre_token++;
    else categories[key]!.live++;
  }
  return {
    accounting: {
      total: snapshot.protocols.length,
      ranked: board.length,
      live_total: liveAll.length,
      live_shown: Math.min(LIVE_ROWS, liveAll.filter((p) => p.category !== 'CEX').length),
      set_aside_versioned: versioned,
      set_aside_cex: cex,
      set_aside_below_cut: below,
    },
    categories,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const peers = buildPeerTable(snapshot);
  const { accounting, categories } = accountFor(snapshot, board);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    global_multiple: round4(peers.globalMultiple),
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.watchlist).length,
    live_size: live.length,
    validation: validateModel(snapshot, model),
    accounting,
    categories,
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, farm steps, values. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
