// Launch Radar, model radar-4: every number on the board is fitted on this snapshot
// and every fitted term had to earn its place out of sample.
//
// Two fitted pieces, both read off the snapshot's own record:
//   1. Value if a token launches. On the priced peers (protocols whose token already
//      trades, in launch-plausible categories, with a listing date) fit
//      ln(market cap / TVL) against candidate terms. A term is kept only if it lowers
//      the typical miss in BOTH tests: leave-one-out and walk-forward (peers listed
//      earlier price peers listed later). Only the size curve survived; family and
//      category effects, 7-day growth, age and chain count were tested and dropped,
//      and a negative control (another row's growth) is tested too and must not help.
//   2. Token odds. On every dated peer in the same categories, a logistic fit of
//      "records a token" on age and size, kept to the terms that lower the Brier
//      score in both a ten-fold test and a walk-forward test.
// Implied value = value if it launches x token odds. The printed ranges are the
// value fit's own leave-one-out residual quantiles, and their coverage is measured,
// not asserted. Rank ranges come from 200 bootstrap refits of the value fit.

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

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'radar-4';

const DAY_MS = 86_400_000;

/** Categories whose "token" is a parent platform's product, never a launch of its own. */
export const HOUSE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

const FAMILIES: Record<string, string[]> = {
  'Lending & credit': ['Lending', 'CDP', 'Risk Curators', 'Onchain Capital Allocator', 'Leveraged Farming', 'Basis Trading', 'Collateral Management'],
  'Trading': ['Dexs', 'Derivatives', 'Aggregator', 'Options', 'Perpetuals', 'Prediction Market'],
  'Yield': ['Yield', 'Yield Aggregator', 'Liquidity Manager', 'Farm', 'Indexes', 'Leveraged Farming'],
  'Staking': ['Staking Pool', 'Restaking'],
  'Real world & other': ['RWA', 'Insurance', 'Payments', 'NFT Lending', 'NFT Marketplace', 'Launchpad', 'Privacy', 'AI Agents', 'Decentralized AI', 'Chain', 'Token Locker', 'Dual-Token Stablecoin', 'DOR', 'Cross Chain Bridge'],
};

export function familyOf(category: string | null): string {
  if (category !== null) for (const [fam, cats] of Object.entries(FAMILIES)) if (cats.includes(category)) return fam;
  return 'Real world & other';
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

function recordsToken(p: SnapshotProtocol): boolean {
  return p.gecko_id !== null || p.symbol !== null;
}

/** The house's own screen, applied at every size: a launch candidate records no token,
 * is no parent's wrapped/staked/bridged product, no exchange shelf and no versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && HOUSE_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name) || WRAPPED_WORD.test(p.name) || EXCHANGE_PREFIX.test(p.name)) return false;
  return true;
}

/** A whole day count from `from` to `to`, clamped at zero; null when a date is absent. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

export function ageYears(asOf: string, listedAt: string | null): number | null {
  const d = ageDays(asOf, listedAt);
  return d === null ? null : d / 365.25;
}

/** 7-day TVL change as a fraction, winsorised; 0 when the snapshot reports none. */
export function growthOf(p: SnapshotProtocol): number {
  if (p.change_7d === null) return 0;
  return Math.max(-0.9, Math.min(2.0, p.change_7d / 100));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))]!;
}

/** Deterministic PRNG so two runs of the program write byte-identical output. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Small ridge solver over standardised columns (normal equations, Gauss-Jordan).
// ---------------------------------------------------------------------------
export interface TermSpec {
  name: string;
  kind: 'cont' | 'group';
  raw?: (p: SnapshotProtocol) => number;
  build?: (p: SnapshotProtocol) => number[];
  lamCols: number[];
  control?: boolean;
}

export interface Fit {
  b: number[];
  predict: (p: SnapshotProtocol) => number;
  colsOf: (p: SnapshotProtocol) => number[];
}

function ridgeSolve(X: number[][], y: number[], lam: number[]): number[] {
  const n = X[0]!.length;
  const A: number[][] = Array.from({ length: n }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i < X.length; i++) {
    const xi = X[i]!;
    for (let j = 0; j < n; j++) {
      A[j]![n]! += xi[j]! * y[i]!;
      for (let k = 0; k < n; k++) A[j]![k]! += xi[j]! * xi[k]!;
    }
  }
  for (let j = 0; j < n; j++) A[j]![j]! += lam[j]!;
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[piv]![c]!)) piv = r;
    const swap = A[c]!; A[c] = A[piv]!; A[piv] = swap;
    const d = A[c]![c]! || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r]![c]! / d;
      if (f === 0) continue;
      for (let k = c; k <= n; k++) A[r]![k]! -= f * A[c]![k]!;
    }
  }
  return A.map((row, i) => row[n]! / (row[i]! || 1e-12));
}

interface Spec {
  t: TermSpec;
  mean?: number;
  sd?: number;
}

function specsFor(rows: SnapshotProtocol[], terms: TermSpec[]): Spec[] {
  return terms.map((t) => {
    if (t.kind === 'cont') {
      const vals = rows.map((p) => t.raw!(p));
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length) || 1;
      return { t, mean, sd };
    }
    return { t };
  });
}

function colsFrom(specs: Spec[], p: SnapshotProtocol): number[] {
  let cols = [1];
  for (const s of specs) {
    if (s.t.kind === 'cont') cols.push((s.t.raw!(p) - s.mean!) / s.sd!);
    else cols = cols.concat(s.t.build!(p));
  }
  return cols;
}

function lamFrom(terms: TermSpec[]): number[] {
  const lam = [0];
  for (const t of terms) lam.push(...t.lamCols);
  return lam;
}

/** Ordinary/ridge least squares of `target` on the active terms, fitted on `rows`. */
export function fitLinear(rows: SnapshotProtocol[], terms: TermSpec[], target: (p: SnapshotProtocol) => number): Fit {
  const specs = specsFor(rows, terms);
  const X = rows.map((p) => colsFrom(specs, p));
  const y = rows.map(target);
  const b = ridgeSolve(X, y, lamFrom(terms));
  return {
    b,
    colsOf: (p) => colsFrom(specs, p),
    predict: (p) => colsFrom(specs, p).reduce((s, v, i) => s + v * b[i]!, 0),
  };
}

/** Logistic regression by deterministic gradient descent (the odds fit). */
export function fitLogistic(rows: SnapshotProtocol[], terms: TermSpec[], target: (p: SnapshotProtocol) => number): Fit {
  const specs = specsFor(rows, terms);
  const X = rows.map((p) => colsFrom(specs, p));
  const y = rows.map(target);
  const lam = lamFrom(terms);
  const n = X[0]!.length;
  const b = new Array<number>(n).fill(0);
  const lr = 0.1;
  const iters = 400;
  for (let it = 0; it < iters; it++) {
    const grad = new Array<number>(n).fill(0);
    for (let i = 0; i < X.length; i++) {
      const z = Math.max(-30, Math.min(30, X[i]!.reduce((s, v, j) => s + v * b[j]!, 0)));
      const e = 1 / (1 + Math.exp(-z)) - y[i]!;
      for (let j = 0; j < n; j++) grad[j]! += (e * X[i]![j]!) / X.length;
    }
    for (let j = 0; j < n; j++) {
      grad[j]! += (lam[j]! * b[j]!) / X.length;
      b[j]! -= lr * grad[j]!;
    }
  }
  return {
    b,
    colsOf: (p) => colsFrom(specs, p),
    predict: (p) => {
      const z = Math.max(-30, Math.min(30, colsFrom(specs, p).reduce((s, v, i) => s + v * b[i]!, 0)));
      return 1 / (1 + Math.exp(-z));
    },
  };
}

// ---------------------------------------------------------------------------
// Evidence sets and term tests. The same selection the research ran, computed
// here at run time so the dashboard prints measured numbers, never typed ones.
// ---------------------------------------------------------------------------

/** Priced peers for the value fit: token trades, launch-plausible category, dated. */
export function valuePeers(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter(
    (p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && !(p.category !== null && HOUSE_CATEGORIES.has(p.category)) && p.listed_at !== null,
  );
}

/** Peers for the odds fit: every dated protocol in launch-plausible categories. */
export function oddsPeers(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter((p) => !(p.category !== null && HOUSE_CATEGORIES.has(p.category)) && p.listed_at !== null);
}

function withControl(rows: SnapshotProtocol[], seed: number): Map<string, number> {
  const rng = mulberry32(seed);
  const perm = rows.map((_, i) => i);
  for (let i = perm.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = perm[i]!; perm[i] = perm[j]!; perm[j] = t;
  }
  const map = new Map<string, number>();
  rows.forEach((p, i) => map.set(p.slug, growthOf(rows[perm[i]!]!)));
  return map;
}

export interface TermResult {
  name: string;
  loo: number;
  wf: number;
  kept: boolean;
  control: boolean;
}

export interface ValueEvidence {
  peers: number;
  terms: TermResult[];
  active_terms: string[];
  flat_loo: number;
  flat_wf: number;
  loo_miss: number;
  wf_miss: number;
  within_2x_pct: number;
  resid_p10: number;
  resid_p25: number;
  resid_p75: number;
  resid_p90: number;
  cover_50_pct: number;
  cover_80_pct: number;
  cover_3x_pct: number;
  intercept: number;
  size_slope: number;
}

export interface OddsEvidence {
  peers: number;
  base_rate: number;
  base_brier: number;
  terms: TermResult[];
  active_terms: string[];
  tenfold_brier: number;
  tenfold_acc_pct: number;
  wf_brier: number;
  wf_acc_pct: number;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

function valueTerms(snapshot: Snapshot, peers: SnapshotProtocol[], control: Map<string, number>): TermSpec[] {
  const cats = [...new Set(peers.map((p) => p.category ?? 'None'))];
  const fams = [...new Set(peers.map((p) => familyOf(p.category)))];
  return [
    { name: 'size curve, ln TVL', kind: 'cont', raw: (p) => Math.log(p.tvl_usd / 1e8), lamCols: [0] },
    { name: 'family effect, ridge 16', kind: 'group', build: (p) => fams.slice(1).map((f) => (familyOf(p.category) === f ? 1 : 0)), lamCols: fams.slice(1).map(() => 16) },
    { name: 'category effect, ridge 64', kind: 'group', build: (p) => cats.slice(1).map((c) => (p.category ?? 'None') === c ? 1 : 0), lamCols: cats.slice(1).map(() => 64) },
    { name: '7-day TVL growth', kind: 'cont', raw: (p) => growthOf(p), lamCols: [0] },
    { name: 'age, years listed', kind: 'cont', raw: (p) => ageYears(snapshot.as_of, p.listed_at) ?? 0, lamCols: [0] },
    { name: 'chain count, ln', kind: 'cont', raw: (p) => Math.log(p.chains.length), lamCols: [0] },
    { name: 'control: growth of another row', kind: 'cont', raw: (p) => control.get(p.slug) ?? 0, lamCols: [0], control: true },
  ];
}

const valueTarget = (p: SnapshotProtocol): number => Math.log(p.mcap_usd! / p.tvl_usd);

function valueErrs(rows: SnapshotProtocol[], predict: (p: SnapshotProtocol) => number): number[] {
  return rows.map((p) => Math.abs(Math.log(p.mcap_usd!) - (Math.log(p.tvl_usd) + predict(p))));
}

function valueLoo(rows: SnapshotProtocol[], terms: TermSpec[]): { mf: number; w2: number } {
  const errs: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const fit = fitLinear(rows.filter((_, j) => j !== i), terms, valueTarget);
    errs.push(...valueErrs([rows[i]!], fit.predict));
  }
  return { mf: Math.exp(median(errs)), w2: errs.filter((e) => e <= Math.log(2)).length / errs.length };
}

function valueWf(rows: SnapshotProtocol[], terms: TermSpec[]): { mf: number } {
  const sorted = [...rows].sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const seedN = Math.floor(sorted.length * 0.5);
  let train = sorted.slice(0, seedN);
  const errs: number[] = [];
  for (let idx = seedN; idx < sorted.length; idx += 8) {
    const fit = fitLinear(train, terms, valueTarget);
    const block = sorted.slice(idx, idx + 8);
    errs.push(...valueErrs(block, fit.predict));
    train = train.concat(block);
  }
  return { mf: Math.exp(median(errs)) };
}

/** Run the value term selection; returns the evidence and the final fit. */
export function buildValueModel(snapshot: Snapshot): { evidence: ValueEvidence; fit: Fit; terms: TermSpec[]; peers: SnapshotProtocol[] } {
  const peers = valuePeers(snapshot);
  const control = withControl(peers, 20261114);
  const terms = valueTerms(snapshot, peers, control);
  const flat = { loo: valueLoo(peers, []), wf: valueWf(peers, []) };
  let active: TermSpec[] = [];
  let cur = { loo: flat.loo, wf: flat.wf };
  const results: TermResult[] = [];
  for (const t of terms) {
    const trial = [...active, t];
    const l = valueLoo(peers, trial);
    const w = valueWf(peers, trial);
    const kept = t.control !== true && cur.loo.mf / l.mf >= 1.02 && cur.wf.mf / w.mf >= 1.02;
    results.push({ name: t.name, loo: round2(l.mf), wf: round2(w.mf), kept, control: t.control === true });
    if (kept) {
      active = trial;
      cur = { loo: l, wf: w };
    }
  }
  const fit = fitLinear(peers, active, valueTarget);
  // Leave-one-out residuals of the final model: the printed ranges and their coverage.
  const residuals: number[] = [];
  for (let i = 0; i < peers.length; i++) {
    const f = fitLinear(peers.filter((_, j) => j !== i), active, valueTarget);
    residuals.push(Math.log(peers[i]!.mcap_usd!) - (Math.log(peers[i]!.tvl_usd) + f.predict(peers[i]!)));
  }
  const p10 = quantile(residuals, 0.1);
  const p25 = quantile(residuals, 0.25);
  const p75 = quantile(residuals, 0.75);
  const p90 = quantile(residuals, 0.9);
  const cover = (lo: number, hi: number): number => Math.round((residuals.filter((e) => e >= lo && e <= hi).length / residuals.length) * 100);
  // Raw-space size curve: ln multiple = intercept + slope * ln(TVL / $100M).
  const sizeTerm = active.find((t) => t.name.startsWith('size curve'));
  let intercept = fit.b[0]!;
  let sizeSlope = 0;
  if (sizeTerm !== undefined) {
    const vals = peers.map((p) => Math.log(p.tvl_usd / 1e8));
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length) || 1;
    const bz = fit.b[1]!;
    sizeSlope = bz / sd;
    intercept = fit.b[0]! - (bz * mean) / sd;
  }
  return {
    evidence: {
      peers: peers.length,
      terms: results,
      active_terms: active.map((t) => t.name),
      flat_loo: round2(flat.loo.mf),
      flat_wf: round2(flat.wf.mf),
      loo_miss: round2(cur.loo.mf),
      wf_miss: round2(cur.wf.mf),
      within_2x_pct: Math.round(cur.loo.w2 * 100),
      resid_p10: round2(p10),
      resid_p25: round2(p25),
      resid_p75: round2(p75),
      resid_p90: round2(p90),
      cover_50_pct: cover(p25, p75),
      cover_80_pct: cover(p10, p90),
      cover_3x_pct: cover(-Math.log(3), Math.log(3)),
      intercept: Math.round(intercept * 1000) / 1000,
      size_slope: Math.round(sizeSlope * 1000) / 1000,
    },
    fit,
    terms: active,
    peers,
  };
}

function oddsTerms(snapshot: Snapshot, peers: SnapshotProtocol[], control: Map<string, number>): TermSpec[] {
  const fams = [...new Set(peers.map((p) => familyOf(p.category)))];
  return [
    { name: 'age, years listed', kind: 'cont', raw: (p) => ageYears(snapshot.as_of, p.listed_at) ?? 0, lamCols: [0.5] },
    { name: 'family effect, ridge 16', kind: 'group', build: (p) => fams.slice(1).map((f) => (familyOf(p.category) === f ? 1 : 0)), lamCols: fams.slice(1).map(() => 16) },
    { name: 'size, ln TVL', kind: 'cont', raw: (p) => Math.log(p.tvl_usd / 1e8), lamCols: [0.5] },
    { name: '7-day TVL growth', kind: 'cont', raw: (p) => growthOf(p), lamCols: [0.5] },
    { name: 'chain count, ln', kind: 'cont', raw: (p) => Math.log(p.chains.length), lamCols: [0.5] },
    { name: 'control: growth of another row', kind: 'cont', raw: (p) => control.get(p.slug) ?? 0, lamCols: [0.5], control: true },
  ];
}

const oddsTarget = (p: SnapshotProtocol): number => (recordsToken(p) ? 1 : 0);

function brier(rows: SnapshotProtocol[], predict: (p: SnapshotProtocol) => number): number {
  return rows.reduce((s, p) => s + (predict(p) - oddsTarget(p)) ** 2, 0) / rows.length;
}

function calledRight(rows: SnapshotProtocol[], predict: (p: SnapshotProtocol) => number): number {
  return rows.filter((p) => (predict(p) >= 0.5) === (oddsTarget(p) === 1)).length / rows.length;
}

function oddsTenFold(rows: SnapshotProtocol[], terms: TermSpec[]): { brier: number; acc: number } {
  const sorted = [...rows].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  let bs = 0;
  let acs = 0;
  for (let f = 0; f < 10; f++) {
    const test = sorted.filter((_, i) => i % 10 === f);
    const train = sorted.filter((_, i) => i % 10 !== f);
    const fit = fitLogistic(train, terms, oddsTarget);
    bs += brier(test, fit.predict) * test.length;
    acs += calledRight(test, fit.predict) * test.length;
  }
  return { brier: bs / rows.length, acc: acs / rows.length };
}

function oddsWf(rows: SnapshotProtocol[], terms: TermSpec[]): { brier: number; acc: number } {
  const sorted = [...rows].sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const seedN = Math.floor(sorted.length * 0.5);
  let train = sorted.slice(0, seedN);
  let bs = 0;
  let acs = 0;
  let n = 0;
  for (let idx = seedN; idx < sorted.length; idx += 20) {
    const fit = fitLogistic(train, terms, oddsTarget);
    const block = sorted.slice(idx, idx + 20);
    bs += brier(block, fit.predict) * block.length;
    acs += calledRight(block, fit.predict) * block.length;
    n += block.length;
    train = train.concat(block);
  }
  return { brier: bs / n, acc: acs / n };
}

/** Run the odds term selection; returns the evidence and the final fit. */
export function buildOddsModel(snapshot: Snapshot): { evidence: OddsEvidence; fit: Fit; terms: TermSpec[]; peers: SnapshotProtocol[] } {
  const peers = oddsPeers(snapshot);
  const control = withControl(peers, 20261114);
  const terms = oddsTerms(snapshot, peers, control);
  const baseRate = peers.reduce((s, p) => s + oddsTarget(p), 0) / peers.length;
  const baseBrier = peers.reduce((s, p) => s + (baseRate - oddsTarget(p)) ** 2, 0) / peers.length;
  let active: TermSpec[] = [];
  let cur = { tf: oddsTenFold(peers, []), wf: oddsWf(peers, []) };
  const results: TermResult[] = [];
  for (const t of terms) {
    const trial = [...active, t];
    const tf = oddsTenFold(peers, trial);
    const w = oddsWf(peers, trial);
    const kept = t.control !== true && tf.brier < cur.tf.brier * 0.99 && w.brier < cur.wf.brier * 0.99;
    results.push({ name: t.name, loo: Math.round(tf.brier * 1000) / 1000, wf: Math.round(w.brier * 1000) / 1000, kept, control: t.control === true });
    if (kept) {
      active = trial;
      cur = { tf, wf: w };
    }
  }
  const fit = fitLogistic(peers, active, oddsTarget);
  return {
    evidence: {
      peers: peers.length,
      base_rate: Math.round(baseRate * 100) / 100,
      base_brier: Math.round(baseBrier * 1000) / 1000,
      terms: results,
      active_terms: active.map((t) => t.name),
      tenfold_brier: Math.round(cur.tf.brier * 1000) / 1000,
      tenfold_acc_pct: Math.round(cur.tf.acc * 100),
      wf_brier: Math.round(cur.wf.brier * 1000) / 1000,
      wf_acc_pct: Math.round(cur.wf.acc * 100),
    },
    fit,
    terms: active,
    peers,
  };
}

// ---------------------------------------------------------------------------
// Farm plans and verdicts. One generator, stated costs: the plan's steps carry
// a dollar cost and a hands-on time each, and the verdict is arithmetic on the
// reader's scenario — expected drop minus fees, against the same money in a
// 4% T-bill, and per hour of the reader's own time.
// ---------------------------------------------------------------------------

/** Assumed cost of one simple transaction, by chain (USD, stated on the page). */
export const GAS_USD: Record<string, number> = {
  Ethereum: 4.0,
  Solana: 0.01,
  Base: 0.05, Arbitrum: 0.05, Optimism: 0.05, 'OP Mainnet': 0.05, ZkSync: 0.05, Linea: 0.05, Scroll: 0.05, Mantle: 0.05, Blast: 0.05, Mode: 0.05,
  'BNB Chain': 0.1, Polygon: 0.1, Avalanche: 0.1, Tron: 0.1, Sui: 0.1, Aptos: 0.1, Near: 0.1, Fantom: 0.1, Gnosis: 0.1, Monad: 0.05, Plasma: 0.05,
};
export const GAS_DEFAULT = 0.25;

export function gasOf(p: SnapshotProtocol): number {
  const chain = p.chains[0];
  return chain !== undefined && GAS_USD[chain] !== undefined ? GAS_USD[chain]! : GAS_DEFAULT;
}

export interface FarmStep {
  k: string;
  text: string;
  cost: number;
  mins: number;
}

export interface Scenario {
  deposit: number;
  dropShare: number;
  weeks: number;
}

export const DEFAULT_SCENARIO: Scenario = { deposit: 10000, dropShare: 0.07, weeks: 12 };

const money = (n: number): string => (n >= 100 ? `$${Math.round(n).toLocaleString('en-US')}` : `$${n.toFixed(2)}`);

function coreAction(p: SnapshotProtocol): string {
  const cat = p.category ?? '';
  if (cat === 'Lending' || cat === 'CDP') return `supply the asset its markets take most of (start with USDC or ETH) on ${p.chains[0] ?? 'its main chain'}; borrow only if the market page shows a points or rewards program, and keep any loan under 50% of the supplied value`;
  if (cat === 'Dexs' || cat === 'Aggregator') return `add liquidity to its deepest stable or ETH pair and route your ordinary swaps through it, so the wallet shows both LP and trader activity`;
  if (cat === 'Derivatives' || cat === 'Perpetuals' || cat === 'Options') return `trade small, hedged perpetual or options volume on its main market — size for survival, not for the leaderboard`;
  if (cat === 'RWA') return `complete any KYC the platform requires first, then subscribe the deposit to its shortest-duration offering`;
  if (cat === 'Risk Curators' || cat === 'Onchain Capital Allocator' || cat === 'Yield' || cat === 'Yield Aggregator') return `deposit into its main vault on ${p.chains[0] ?? 'its main chain'}; read the strategy page first and avoid any vault whose yield is mostly an unlisted points token`;
  return `use its core product the way its documentation describes, with the full deposit size below`;
}

/** The nine-step plan for one protocol, each step costed and timed. */
export function farmPlan(p: SnapshotProtocol, impliedUsd: number): FarmStep[] {
  const gas = gasOf(p);
  const chain = p.chains[0] ?? 'its main chain';
  const tvl = p.tvl_usd;
  const sharePct = (DEFAULT_SCENARIO.deposit / (tvl + DEFAULT_SCENARIO.deposit)) * 100;
  const exitTvl = tvl * 0.83;
  const steps: FarmStep[] = [
    { k: 'SETUP', text: `Set up a wallet used only for this farm (a hardware-backed account is best) and keep about ${money(Math.max(5, gas * 20))} of ${chain} gas in it, bought on an exchange.`, cost: 1.0, mins: 10 },
    { k: 'VERIFY', text: `Reach ${p.name} from its DefiLlama page (defillama.com/protocol/${p.slug}) or its official accounts; bookmark the app and match contract addresses against its docs. Never sign an approval from a link sent in a DM.`, cost: 0, mins: 5 },
    { k: 'FUND', text: `Withdraw the ${money(DEFAULT_SCENARIO.deposit)} plan deposit straight to ${chain} from an exchange that supports it, or bridge from Ethereum with a large bridge that lists ${chain}. The plan is ${sharePct.toFixed(2)}% of ${p.name}'s ${money(tvl)} TVL.`, cost: 1.0, mins: 10 },
    { k: 'RISK', text: `Read the risk page before any deposit: who can pause withdrawals, what the contracts hold, and whether a parent protocol or a single strategy can fail underneath. The deposit is the capital at risk, not the fees.`, cost: 0, mins: 10 },
    { k: 'CORE', text: `Put the deposit to work: ${coreAction(p)}. Start with a $100 test, confirm the receipt or position shows correctly, then size up to the full ${money(DEFAULT_SCENARIO.deposit)}.`, cost: gas * 3, mins: 15 },
    { k: 'DEEPEN', text: `Hold the position where ${p.name} can see it: keep any receipt token in the same wallet, or post it only where the protocol itself lists a boost. Never loop the same position more than once.`, cost: gas * 1, mins: 10 },
    { k: 'CADENCE', text: `${p.name} has run ${p.listed_at ? `since ${p.listed_at}` : 'with no listing date recorded'} with no token recorded. Touch the position once a week — a top-up, a claim or a vote — so the wallet shows steady use rather than one deposit. Cost is one transaction a week for ${DEFAULT_SCENARIO.weeks} weeks.`, cost: gas * DEFAULT_SCENARIO.weeks, mins: 5 * DEFAULT_SCENARIO.weeks },
    { k: 'WATCH', text: `Exit rule, checked weekly: withdraw if TVL prints below ${money(exitTvl)}, which is −17% from today's ${money(tvl)} (its last week was ${p.change_7d === null ? 'not reported' : `${p.change_7d.toFixed(1)}%`}); also exit if withdrawals pause or the team says a snapshot has already been taken.`, cost: 0, mins: 5 * DEFAULT_SCENARIO.weeks },
    { k: 'RECORD', text: `Keep a ledger from the first transaction: date, hash, asset, amount and the dollar value of the deposit, every top-up, claim and withdrawal. A claim may ask the wallet to prove its history, and a drop is taxable income in many places at the value on the day it arrives.`, cost: 0, mins: 10 },
  ];
  return steps;
}

export function farmStepStrings(p: SnapshotProtocol, impliedUsd: number): string[] {
  return farmPlan(p, impliedUsd).map((s, i) => {
    const cost = s.cost === 0 ? 'free' : money(s.cost);
    const time = s.mins >= 60 && s.k === 'CADENCE' ? `5 min a week for ${DEFAULT_SCENARIO.weeks} weeks hands-on` : s.k === 'WATCH' ? `5 min a week for ${DEFAULT_SCENARIO.weeks} weeks` : `${s.mins} min hands-on`;
    return `${i + 1}. ${s.k} — ${s.text} Cost: ${cost}. Time: ${time}.`;
  });
}

export interface Verdict {
  drop: number;
  fees: number;
  net: number;
  hours: number;
  perHour: number;
  bench: number;
  verdict: 'FARM' | 'MARGINAL' | 'SKIP';
}

/** The verdict arithmetic: expected drop at the scenario's drop share, minus the
 * plan's fees, against the T-bill on the same deposit and the reader's hours. */
export function farmVerdict(p: SnapshotProtocol, impliedUsd: number, sc: Scenario): Verdict {
  const gas = gasOf(p);
  const drop = impliedUsd * sc.dropShare * (sc.deposit / (p.tvl_usd + sc.deposit));
  const fees = 2.0 + gas * (4 + sc.weeks);
  const net = drop - fees;
  const hours = (70 + 10 * sc.weeks) / 60;
  const perHour = net / hours;
  const bench = sc.deposit * 0.04 * (sc.weeks / 52);
  const verdict = net >= bench && perHour >= 25 ? 'FARM' : net > 0 ? 'MARGINAL' : 'SKIP';
  return { drop, fees, net, hours, perHour, bench, verdict };
}

// ---------------------------------------------------------------------------
// The board, the accounting and the dashboard's dataset.
// ---------------------------------------------------------------------------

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
  token_status: string;
  watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  model: {
    multiple: number;
    value_if_launches_usd: number;
    odds: number;
    p25_usd: number;
    p75_usd: number;
    p10_usd: number;
    p90_usd: number;
    rank_lo: number;
    rank_hi: number;
  };
  farm_steps: string[];
}

export interface RadarRow extends BoardRow {
  family: string;
  gas_usd: number;
  steps: FarmStep[];
  verdict: Verdict;
  peers: { name: string; symbol: string | null; category: string | null; tvl_usd: number; mcap_usd: number; model_usd: number }[];
}

export interface LiveRow {
  name: string;
  slug: string;
  symbol: string | null;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  ratio: number;
  model_usd: number;
}

export interface AccountingGroup {
  key: string;
  label: string;
  count: number;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  value: ValueEvidence;
  odds: OddsEvidence;
  value_peers: SnapshotProtocol[];
  odds_peers: SnapshotProtocol[];
  rows: RadarRow[];
  live: LiveRow[];
  accounting: AccountingGroup[];
  totals: { board_tvl: number; board_implied: number };
}

const roundInt = (n: number): number => Math.round(n);

interface Subject {
  p: SnapshotProtocol;
  multiple: number;
  valueIf: number;
  odds: number;
  implied: number;
}

function subjects(snapshot: Snapshot, valueFit: Fit, oddsFit: Fit): Subject[] {
  const out: Subject[] = [];
  for (const p of snapshot.protocols) {
    if (!isRankable(p)) continue;
    const lnMult = valueFit.predict(p);
    const multiple = Math.exp(lnMult);
    const valueIf = p.tvl_usd * multiple;
    const odds = oddsFit.predict(p);
    out.push({ p, multiple, valueIf, odds, implied: valueIf * odds });
  }
  out.sort((a, b) => b.implied - a.implied);
  return out;
}

/** Rank ranges from 200 bootstrap refits of the value fit (odds held fixed). */
function rankRanges(snapshot: Snapshot, subs: Subject[], valueModel: ReturnType<typeof buildValueModel>): Map<string, { lo: number; hi: number }> {
  const rng = mulberry32(20261129);
  const peers = valueModel.peers;
  const ranks = new Map<string, number[]>();
  for (const s of subs) ranks.set(s.p.slug, []);
  for (let r = 0; r < 200; r++) {
    const sample = Array.from({ length: peers.length }, () => peers[Math.floor(rng() * peers.length)]!);
    const fit = fitLinear(sample, valueModel.terms, valueTarget);
    const scored = subs.map((s) => ({ slug: s.p.slug, v: s.p.tvl_usd * Math.exp(fit.predict(s.p)) * s.odds }));
    scored.sort((a, b) => b.v - a.v);
    scored.forEach((s, i) => ranks.get(s.slug)!.push(i + 1));
  }
  const out = new Map<string, { lo: number; hi: number }>();
  for (const [slug, rs] of ranks) out.set(slug, { lo: quantile(rs, 0.1), hi: quantile(rs, 0.9) });
  return out;
}

function nearestPeers(snapshot: Snapshot, p: SnapshotProtocol, valueFit: Fit): RadarRow['peers'] {
  const priced = snapshot.protocols.filter((q) => q.mcap_usd !== null && q.mcap_usd > 0 && q.tvl_usd > 0);
  const sameCat = priced.filter((q) => q.category === p.category);
  const sameFam = priced.filter((q) => q.category !== p.category && familyOf(q.category) === familyOf(p.category));
  const pool = [...sameCat.sort((a, b) => b.tvl_usd - a.tvl_usd), ...sameFam.sort((a, b) => b.tvl_usd - a.tvl_usd)].slice(0, 8);
  return pool.map((q) => ({
    name: q.name,
    symbol: q.symbol,
    category: q.category,
    tvl_usd: q.tvl_usd,
    mcap_usd: q.mcap_usd!,
    model_usd: roundInt(q.tvl_usd * Math.exp(valueFit.predict(q))),
  }));
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const valueModel = buildValueModel(snapshot);
  const oddsModel = buildOddsModel(snapshot);
  const subs = subjects(snapshot, valueModel.fit, oddsModel.fit);
  const ranges = rankRanges(snapshot, subs, valueModel);
  const ev = valueModel.evidence;
  const watch = new Set(snapshot.watchlist);

  const board: BoardRow[] = subs.map((s, i) => {
    const range = ranges.get(s.p.slug)!;
    const row: BoardRow = {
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
      watchlist: watch.has(s.p.slug),
      age_days: ageDays(snapshot.as_of, s.p.listed_at),
      implied_value_usd: Math.max(1, roundInt(s.implied)),
      model: {
        multiple: Math.round(s.multiple * 10000) / 10000,
        value_if_launches_usd: roundInt(s.valueIf),
        odds: Math.round(s.odds * 1000) / 1000,
        p25_usd: roundInt(s.valueIf * Math.exp(ev.resid_p25) * s.odds),
        p75_usd: roundInt(s.valueIf * Math.exp(ev.resid_p75) * s.odds),
        p10_usd: roundInt(s.valueIf * Math.exp(ev.resid_p10) * s.odds),
        p90_usd: roundInt(s.valueIf * Math.exp(ev.resid_p90) * s.odds),
        rank_lo: range.lo,
        rank_hi: range.hi,
      },
      farm_steps: farmStepStrings(s.p, s.implied),
    };
    return row;
  });

  const rows: RadarRow[] = board.map((r) => {
    const p = snapshot.protocols.find((q) => q.slug === r.slug)!;
    return {
      ...r,
      family: familyOf(p.category),
      gas_usd: gasOf(p),
      steps: farmPlan(p, r.implied_value_usd),
      verdict: farmVerdict(p, r.implied_value_usd, DEFAULT_SCENARIO),
      peers: nearestPeers(snapshot, p, valueModel.fit),
    };
  });

  const priced = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const live: LiveRow[] = [...priced].sort((a, b) => b.tvl_usd - a.tvl_usd).slice(0, 36).map((p) => ({
    name: p.name,
    slug: p.slug,
    symbol: p.symbol,
    category: p.category,
    tvl_usd: p.tvl_usd,
    mcap_usd: p.mcap_usd!,
    ratio: Math.round((p.mcap_usd! / p.tvl_usd) * 1000) / 1000,
    model_usd: roundInt(p.tvl_usd * Math.exp(valueModel.fit.predict(p))),
  }));

  // Accounting: every protocol in exactly one group, in this order.
  const rankedSlugs = new Set(board.map((r) => r.slug));
  const groups: AccountingGroup[] = [
    { key: 'ranked_watchlist', label: 'Ranked — watchlist', count: 0 },
    { key: 'ranked_early', label: 'Ranked — off-list (below the floor, or a parent records a token)', count: 0 },
    { key: 'priced', label: 'Token trades — priced comp', count: 0 },
    { key: 'token_no_cap', label: 'Token recorded — no usable cap', count: 0 },
    { key: 'out_parent', label: 'Out — bridge or liquid staking product', count: 0 },
    { key: 'out_exchange', label: 'Out — exchange', count: 0 },
    { key: 'out_versioned', label: 'Out — versioned or wrapped', count: 0 },
    { key: 'out_other', label: 'Out — other', count: 0 },
  ];
  const bump = (key: string): void => { groups.find((g) => g.key === key)!.count++; };
  for (const p of snapshot.protocols) {
    if (p.mcap_usd !== null && p.mcap_usd > 0) bump('priced');
    else if (recordsToken(p)) bump('token_no_cap');
    else if (rankedSlugs.has(p.slug)) bump(watch.has(p.slug) ? 'ranked_watchlist' : 'ranked_early');
    else if (p.category !== null && ['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC'].includes(p.category)) bump('out_parent');
    else if ((p.category !== null && p.category === 'CEX') || EXCHANGE_PREFIX.test(p.name)) bump('out_exchange');
    else if (VERSIONED.test(p.name) || WRAPPED_WORD.test(p.name)) bump('out_versioned');
    else bump('out_other');
  }

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.watchlist).length,
    value: valueModel.evidence,
    odds: oddsModel.evidence,
    value_peers: valueModel.peers,
    odds_peers: oddsModel.peers,
    rows,
    live,
    accounting: groups,
    totals: {
      board_tvl: board.reduce((s, r) => s + r.tvl_usd, 0),
      board_implied: board.reduce((s, r) => s + r.implied_value_usd, 0),
    },
  };
  return { board, radar };
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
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
