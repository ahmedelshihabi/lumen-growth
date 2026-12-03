import { describe, expect, it } from 'vitest';
import { leaderScore, metricDelta, rankBy, totalsById, videoStatsById } from './compare';
import { aggregate, rangeEnding, previousRange } from './metrics';

const row = (date: string, id: string, spend: number, revenue = 0, impressions = 1000, clicks = 10, conversions = 1) => ({
  date,
  id,
  spend,
  revenue,
  impressions,
  clicks,
  conversions,
});

describe('totalsById', () => {
  it('aggregates rows per key inside the range only', () => {
    const range = { start: '2026-11-01', end: '2026-11-07' };
    const rows = [
      row('2026-11-01', 'a', 10, 40),
      row('2026-11-03', 'a', 20, 60),
      row('2026-11-02', 'b', 5, 0),
      row('2026-10-31', 'a', 999, 999), // outside the range
    ];
    const m = totalsById(rows, range, (r) => r.id);
    expect(m.get('a')!.spend).toBe(30);
    expect(m.get('a')!.revenue).toBe(100);
    expect(m.get('a')!.roas).toBeCloseTo(100 / 30);
    expect(m.get('b')!.spend).toBe(5);
  });
});

describe('metricDelta', () => {
  const curr = aggregate([row('2026-11-08', 'a', 30, 120)]);
  it('is null when there is no previous data', () => {
    expect(metricDelta(curr, undefined, 'spend')).toBeNull();
  });
  it('is null when the previous value is 0', () => {
    const prev = aggregate([row('2026-11-01', 'a', 10, 0)]);
    expect(metricDelta(curr, prev, 'revenue')).toBeNull();
  });
  it('computes the change against the previous period', () => {
    const prev = aggregate([row('2026-11-01', 'a', 20, 60)]);
    expect(metricDelta(curr, prev, 'spend')).toBeCloseTo(0.5);
    expect(metricDelta(curr, prev, 'roas')).toBeCloseTo(4 / 3 - 1); // 3 -> 4
  });
});

describe('rankBy', () => {
  it('excludes non-qualifying items and ranks best first', () => {
    const items = [{ n: 'a', v: 1 }, { n: 'b', v: null as number | null }, { n: 'c', v: 3 }, { n: 'd', v: 2 }];
    const r = rankBy(items, (x) => x.v);
    expect(r.map((x) => [x.item.n, x.rank])).toEqual([['c', 1], ['d', 2], ['a', 3]]);
  });
  it('shares ranks on equal score and tie, then skips', () => {
    const items = [
      { n: 'a', v: 2, s: 100 },
      { n: 'b', v: 2, s: 100 },
      { n: 'c', v: 2, s: 50 },
      { n: 'd', v: 1, s: 500 },
    ];
    const r = rankBy(items, (x) => x.v, { tie: (x) => x.s });
    expect(r.map((x) => [x.item.n, x.rank])).toEqual([['a', 1], ['b', 1], ['c', 3], ['d', 4]]);
  });
  it('limits the list after ranking', () => {
    const items = [5, 4, 3, 2, 1].map((v) => ({ v }));
    expect(rankBy(items, (x) => x.v, { limit: 2 }).map((x) => x.score)).toEqual([5, 4]);
  });
});

describe('leaderScore', () => {
  const base = aggregate([row('2026-11-01', 'a', 100, 400, 10000, 200, 5)]);
  it('roas needs spend and revenue', () => {
    expect(leaderScore('roas', { totals: base, hookRate: null })).toBeCloseTo(4);
    const noRev = aggregate([row('2026-11-01', 'a', 100, 0)]);
    expect(leaderScore('roas', { totals: noRev, hookRate: null })).toBeNull();
  });
  it('ctr needs impressions', () => {
    expect(leaderScore('ctr', { totals: base, hookRate: null })).toBeCloseTo(0.02);
    const noImp = aggregate([row('2026-11-01', 'a', 100, 400, 0, 0, 0)]);
    expect(leaderScore('ctr', { totals: noImp, hookRate: null })).toBeNull();
  });
  it('hook needs a measured hook rate (video)', () => {
    expect(leaderScore('hook', { totals: base, hookRate: 0.31 })).toBeCloseTo(0.31);
    expect(leaderScore('hook', { totals: base, hookRate: null })).toBeNull();
  });
  it('cpa is negated so the lowest cost wins, and needs conversions', () => {
    expect(leaderScore('cpa', { totals: base, hookRate: null })).toBeCloseTo(-20);
    const noConv = aggregate([row('2026-11-01', 'a', 100, 0, 1000, 10, 0)]);
    expect(leaderScore('cpa', { totals: noConv, hookRate: null })).toBeNull();
  });
});

describe('videoStatsById', () => {
  it('sums views and impressions per creative inside the range', () => {
    const range = { start: '2026-11-01', end: '2026-11-07' };
    const m = videoStatsById(
      [
        { date: '2026-11-01', creativeId: 'a', videoViews3s: 30, impressions: 100 },
        { date: '2026-11-02', creativeId: 'a', videoViews3s: 50, impressions: 100 },
        { date: '2026-10-30', creativeId: 'a', videoViews3s: 999, impressions: 999 },
      ],
      range,
    );
    expect(m.get('a')).toEqual({ views: 80, impressions: 200 });
  });
});

describe('previous period wiring', () => {
  it('previousRange produces the equally long range right before', () => {
    const range = rangeEnding('2026-11-30', 7);
    const prev = previousRange(range, 7);
    expect(range).toEqual({ start: '2026-11-24', end: '2026-11-30' });
    expect(prev).toEqual({ start: '2026-11-17', end: '2026-11-23' });
  });
});
