import { describe, expect, it } from 'vitest';
import {
  mapTikTokReportRow,
  mapTikTokStatus,
  tiktokAdFormat,
  tiktokAuthorizeUrl,
  tiktokDailyBudget,
  tiktokReportMetrics,
} from './tiktok.ts';

describe('tiktokAuthorizeUrl', () => {
  it('builds the portal auth URL with app_id, redirect and state', () => {
    const u = tiktokAuthorizeUrl('123', 'https://x.supabase.co/functions/v1/tiktok-oauth-callback', 'st.ate');
    expect(u.startsWith('https://business-api.tiktok.com/portal/auth?')).toBe(true);
    expect(u).toContain('app_id=123');
    expect(u).toContain('state=st.ate');
    expect(u).toContain(encodeURIComponent('https://x.supabase.co/functions/v1/tiktok-oauth-callback'));
  });
});

describe('mapTikTokStatus', () => {
  it('maps ENABLE to ACTIVE, everything else to PAUSED', () => {
    expect(mapTikTokStatus('ENABLE')).toBe('ACTIVE');
    expect(mapTikTokStatus('DISABLE')).toBe('PAUSED');
    expect(mapTikTokStatus(undefined)).toBe('PAUSED');
  });
});

describe('tiktokAdFormat', () => {
  it('maps image_mode to our formats', () => {
    expect(tiktokAdFormat('VIDEO')).toBe('video');
    expect(tiktokAdFormat('CAROUSEL')).toBe('carousel');
    expect(tiktokAdFormat('SINGLE_IMAGE')).toBe('image');
    expect(tiktokAdFormat(undefined)).toBe('image');
  });
});

describe('tiktokDailyBudget', () => {
  it('returns the budget only for daily-budget campaigns', () => {
    expect(tiktokDailyBudget(50, 'BUDGET_MODE_DAY')).toBe(50);
    expect(tiktokDailyBudget('75.5', 'BUDGET_MODE_DAY')).toBe(75.5);
    expect(tiktokDailyBudget(50, 'BUDGET_MODE_TOTAL')).toBeNull();
    expect(tiktokDailyBudget(undefined, 'BUDGET_MODE_DAY')).toBeNull();
  });
});

describe('mapTikTokReportRow', () => {
  const dims = { campaign_id: 'c1', ad_id: 'a1', stat_time_day: '2026-11-30 00:00:00' };
  const metrics = {
    spend: 12.5,
    impressions: '1000',
    reach: 800,
    clicks: 40,
    conversions: 3,
    total_purchase_value: 99.9,
    video_watched_2s: 120,
    frequency: 1.25,
  };

  it('maps an ad-level row, accepting string or number metrics', () => {
    const r = mapTikTokReportRow({ dimensions: dims, metrics }, 'ad');
    expect(r).toEqual({
      level: 'ad',
      campaign_id: 'c1',
      ad_id: 'a1',
      date: '2026-11-30',
      spend: 12.5,
      impressions: 1000,
      reach: 800,
      clicks: 40,
      conversions: 3,
      revenue: 99.9,
      video_views_3s: 120,
      frequency: 1.25,
    });
  });

  it('campaign-level rows carry ad_id "" and ignore the ad dimension', () => {
    const r = mapTikTokReportRow({ dimensions: { campaign_id: 'c1', stat_time_day: '2026-11-30 00:00:00' }, metrics }, 'campaign');
    expect(r!.ad_id).toBe('');
    expect(r!.level).toBe('campaign');
  });

  it('rejects rows without a campaign id or a parseable date', () => {
    expect(mapTikTokReportRow({ dimensions: { stat_time_day: '2026-11-30 00:00:00' }, metrics }, 'campaign')).toBeNull();
    expect(mapTikTokReportRow({ dimensions: { campaign_id: 'c1', stat_time_day: '30/11/2026' }, metrics }, 'campaign')).toBeNull();
    expect(mapTikTokReportRow({ dimensions: { campaign_id: 'c1', stat_time_day: '2026-11-30 00:00:00' }, metrics }, 'ad')).toBeNull();
  });

  it('defaults missing metrics to 0', () => {
    const r = mapTikTokReportRow({ dimensions: dims, metrics: {} }, 'ad');
    expect(r!.spend).toBe(0);
    expect(r!.revenue).toBe(0);
  });
});

describe('tiktokReportMetrics', () => {
  it('adds the video metric only at ad level', () => {
    expect(tiktokReportMetrics('campaign')).not.toContain('video_watched_2s');
    expect(tiktokReportMetrics('ad')).toContain('video_watched_2s');
    expect(tiktokReportMetrics('ad')).toContain('total_purchase_value');
  });
});
