import { describe, expect, it } from 'vitest';
import { buildReport, type ReportInsightRow } from './report.ts';

const crows: ReportInsightRow[] = [
  { date: '2026-11-01', channel: 'meta', campaign_id: 'c1', spend: 100, impressions: 10000, clicks: 200, conversions: 10, revenue: 400 },
  { date: '2026-11-01', channel: 'meta', campaign_id: 'c2', spend: 50, impressions: 5000, clicks: 100, conversions: 2, revenue: 0 },
  { date: '2026-11-02', channel: 'tiktok', campaign_id: 'c2', spend: 25, impressions: 2500, clicks: 50, conversions: 1, revenue: 75 },
  { date: '2026-10-01', channel: 'meta', campaign_id: 'c1', spend: 999, impressions: 1, clicks: 1, conversions: 1, revenue: 1 }, // out of range
];

const arows: ReportInsightRow[] = [
  { date: '2026-11-01', channel: 'meta', campaign_id: 'c1', ad_id: 'a1', spend: 60, impressions: 6000, clicks: 120, conversions: 6, revenue: 240 },
  { date: '2026-11-01', channel: 'meta', campaign_id: 'c1', ad_id: 'a2', spend: 40, impressions: 4000, clicks: 80, conversions: 4, revenue: 160 },
];

const campaignMeta = [
  { meta_campaign_id: 'c1', channel: 'meta', name: 'Prospecting', status: 'ACTIVE' },
  { meta_campaign_id: 'c2', channel: 'meta', name: 'Retargeting', status: 'PAUSED' },
  { meta_campaign_id: 'c2', channel: 'tiktok', name: 'TT Spark', status: 'ACTIVE' },
];
const adMeta = [
  { meta_ad_id: 'a1', channel: 'meta', name: 'Hook A', format: 'video' },
  { meta_ad_id: 'a2', channel: 'meta', name: 'Static B', format: 'image' },
];

describe('buildReport', () => {
  const report = buildReport(crows, arows, campaignMeta, adMeta, [], '2026-11-01', '2026-11-30');

  it('computes KPIs over the range only, across channels', () => {
    expect(report.kpis.spend).toBe(175);
    expect(report.kpis.impressions).toBe(17500);
    expect(report.kpis.clicks).toBe(350);
    expect(report.kpis.revenue).toBe(475);
    expect(report.kpis.roas).toBe(2.71);
    expect(report.kpis.ctr).toBe(0.02);
    expect(report.kpis.cpa).toBe(13.46);
  });

  it('builds a daily series sorted by date', () => {
    expect(report.daily).toEqual([
      { date: '2026-11-01', spend: 150, revenue: 400, conversions: 12 },
      { date: '2026-11-02', spend: 25, revenue: 75, conversions: 1 },
    ]);
  });

  it('keeps same-id campaigns on different channels separate, sorted by spend', () => {
    expect(report.campaigns.map((c) => c.name)).toEqual(['Prospecting', 'Retargeting', 'TT Spark']);
    expect(report.campaigns[0]).toMatchObject({ channel: 'meta', spend: 100, roas: 4, status: 'ACTIVE' });
    expect(report.campaigns[2]).toMatchObject({ channel: 'tiktok', spend: 25 });
  });

  it('ranks creatives by spend with meta', () => {
    expect(report.creatives.map((c) => c.name)).toEqual(['Hook A', 'Static B']);
    expect(report.creatives[0]).toMatchObject({ format: 'video', roas: 4 });
  });

  it('returns null shopify block when there are no real orders', () => {
    expect(report.shopify).toBeNull();
  });

  it('counts each real order once; cancelled and test orders excluded', () => {
    const r = buildReport(crows, arows, campaignMeta, adMeta, [
      { total_price: 300, currency: 'EGP', cancelled_at: null, test: false },
      { total_price: 200, currency: 'EGP', cancelled_at: null, test: false },
      { total_price: 500, currency: 'EGP', cancelled_at: '2026-11-03T00:00:00Z', test: false },
      { total_price: 700, currency: 'EGP', cancelled_at: null, test: true },
    ], '2026-11-01', '2026-11-30');
    expect(r.shopify).toEqual({ orders: 2, revenue: 500, currency: 'EGP', store_roas: 2.86 });
  });

  it('null rates when the denominator is 0', () => {
    const r = buildReport([], [], [], [], [], '2026-11-01', '2026-11-30');
    expect(r.kpis.roas).toBeNull();
    expect(r.kpis.ctr).toBeNull();
    expect(r.kpis.cpa).toBeNull();
    expect(r.daily).toEqual([]);
  });
});
