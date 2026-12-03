/**
 * Period comparison and creative ranking. Pure functions, unit tested in
 * compare.test.ts, shared by the Campaigns table (vs previous period) and
 * the Creatives leaderboard.
 */
import { aggregate, filterRange, groupBy, pctChange, type Summable, type Totals } from './metrics';
import type { DateRange, ISODate } from '../data/types';

export type CompareMetric = 'spend' | 'revenue' | 'roas' | 'cpa' | 'ctr' | 'conversions';

/** Totals per key over `range`; rows outside the range are ignored. */
export function totalsById<R extends Summable & { date: ISODate }>(
  rows: readonly R[],
  range: DateRange,
  key: (r: R) => string,
): Map<string, Totals> {
  const by = groupBy(filterRange(rows, range), key);
  const out = new Map<string, Totals>();
  for (const [k, rs] of Object.entries(by)) out.set(k, aggregate(rs));
  return out;
}

/**
 * % change of one metric vs the previous period. Null when there is no
 * previous data for the item, or the previous value is 0 (no base to compare).
 */
export function metricDelta(curr: Totals, prev: Totals | undefined, key: CompareMetric): number | null {
  if (!prev) return null;
  return pctChange(curr[key], prev[key]);
}

export interface Ranked<T> {
  item: T;
  /** 1-based; items equal on score AND tie value share a rank (1, 2, 2, 4). */
  rank: number;
  score: number;
}

/**
 * Rank items by score, best first. Null/NaN scores are excluded (item does
 * not qualify). `tie` breaks equal scores deterministically (e.g. by spend).
 * `limit` keeps the top N rows after ranking.
 */
export function rankBy<T>(
  items: readonly T[],
  score: (t: T) => number | null,
  opts: { tie?: (t: T) => number; limit?: number } = {},
): Ranked<T>[] {
  const tie = opts.tie ?? (() => 0);
  const scored = items
    .map((item) => ({ item, s: score(item) }))
    .filter((x): x is { item: T; s: number } => x.s !== null && Number.isFinite(x.s))
    .sort((a, b) => b.s - a.s || tie(b.item) - tie(a.item));
  const out: Ranked<T>[] = [];
  let rank = 0;
  for (let i = 0; i < scored.length; i++) {
    if (i === 0 || scored[i].s !== scored[i - 1].s || tie(scored[i].item) !== tie(scored[i - 1].item)) rank = i + 1;
    out.push({ item: scored[i].item, rank, score: scored[i].s });
  }
  return opts.limit ? out.slice(0, opts.limit) : out;
}

export type LeaderboardMetric = 'roas' | 'ctr' | 'hook' | 'cpa';

export interface LeaderboardEntry {
  totals: Totals;
  hookRate: number | null;
}

/**
 * Leaderboard score; null means the creative does not qualify for the metric
 * (no spend/revenue for ROAS, no impressions for CTR, static creative for
 * hook rate, no conversions for CPA). Higher is always better: CPA is
 * negated so the lowest cost ranks first.
 */
export function leaderScore(metric: LeaderboardMetric, e: LeaderboardEntry): number | null {
  const t = e.totals;
  switch (metric) {
    case 'roas':
      return t.spend > 0 && t.revenue > 0 ? t.roas : null;
    case 'ctr':
      return t.impressions > 0 ? t.ctr : null;
    case 'hook':
      return e.hookRate !== null && e.hookRate > 0 ? e.hookRate : null;
    case 'cpa':
      return t.conversions > 0 ? -t.cpa : null;
  }
}

/** 3s video views + impressions per creative over a range (hook-rate deltas). */
export function videoStatsById<R extends { date: ISODate; creativeId: string; videoViews3s: number; impressions: number }>(
  rows: readonly R[],
  range: DateRange,
): Map<string, { views: number; impressions: number }> {
  const out = new Map<string, { views: number; impressions: number }>();
  for (const r of filterRange(rows, range)) {
    const cur = out.get(r.creativeId) ?? { views: 0, impressions: 0 };
    cur.views += r.videoViews3s;
    cur.impressions += r.impressions;
    out.set(r.creativeId, cur);
  }
  return out;
}
