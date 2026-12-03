/**
 * TikTok for Business (Marketing API v1.3) constants and pure helpers.
 * No I/O here: imported by the TikTok Edge Functions and unit tested.
 *
 * VERIFY: endpoint paths and field names against
 * https://business-api.tiktok.com/portal/docs (Marketing API v1.3) before
 * the first live sync; TikTok returns most report metrics as JSON numbers,
 * but we accept strings too.
 */

export const TIKTOK_AUTH_URL = 'https://business-api.tiktok.com/portal/auth';
export const TIKTOK_API_BASE = 'https://business-api.tiktok.com/open_api/v1.3';
export const TIKTOK_SYNC_DAYS = 30;

/** VERIFY: scope list for the Lumen TikTok app (read-only reporting). */
export const TIKTOK_SCOPES = ['advertiser.read', 'report.read'];

export function tiktokAuthorizeUrl(appId: string, redirectUri: string, state: string): string {
  const p = new URLSearchParams({ app_id: appId, redirect_uri: redirectUri, state });
  return `${TIKTOK_AUTH_URL}?${p.toString()}`;
}

/** Campaign operation_status -> our status vocabulary (same as Meta mapping). */
export function mapTikTokStatus(s: string | undefined): string {
  return (s ?? '').toUpperCase() === 'ENABLE' ? 'ACTIVE' : 'PAUSED';
}

/** Ad creative format from the ad's image_mode. VERIFY: image_mode values. */
export function tiktokAdFormat(imageMode: string | undefined): string {
  const m = (imageMode ?? '').toUpperCase();
  if (m.includes('VIDEO')) return 'video';
  if (m.includes('CAROUSEL') || m.includes('MULTI')) return 'carousel';
  return 'image';
}

/** Daily budget in major currency units; null when the campaign has no daily budget. */
export function tiktokDailyBudget(budget: number | string | undefined, budgetMode: string | undefined): number | null {
  if ((budgetMode ?? '').toUpperCase() !== 'BUDGET_MODE_DAY') return null;
  const n = Number(budget);
  return Number.isFinite(n) ? n : null;
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export interface TikTokReportRow {
  dimensions: { campaign_id?: string; ad_id?: string; stat_time_day?: string };
  metrics: Record<string, unknown>;
}

export interface InsightUpsert {
  level: 'campaign' | 'ad';
  campaign_id: string;
  ad_id: string;
  date: string;
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  conversions: number;
  revenue: number;
  video_views_3s: number;
  frequency: number;
}

/**
 * One row of /report/integrated/get/ (data_level AUCTION_CAMPAIGN or
 * AUCTION_AD, daily dimension) -> an insights_daily upsert. Returns null for
 * rows without the ids/date we key on.
 * VERIFY: metric names total_purchase_value (revenue) and video_watched_2s.
 */
export function mapTikTokReportRow(row: TikTokReportRow, level: 'campaign' | 'ad'): InsightUpsert | null {
  const campaignId = row.dimensions?.campaign_id;
  const day = (row.dimensions?.stat_time_day ?? '').slice(0, 10);
  if (!campaignId || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const adId = level === 'ad' ? (row.dimensions?.ad_id ?? '') : '';
  if (level === 'ad' && !adId) return null;
  const m = row.metrics ?? {};
  return {
    level,
    campaign_id: campaignId,
    ad_id: adId,
    date: day,
    spend: num(m.spend),
    impressions: num(m.impressions),
    reach: num(m.reach),
    clicks: num(m.clicks),
    conversions: num(m.conversions),
    revenue: num(m.total_purchase_value),
    video_views_3s: num(m.video_watched_2s),
    frequency: num(m.frequency),
  };
}

/** Metrics requested per level. Kept small: only what insights_daily stores. */
export function tiktokReportMetrics(level: 'campaign' | 'ad'): string[] {
  const base = ['spend', 'impressions', 'reach', 'clicks', 'conversions', 'total_purchase_value', 'frequency'];
  return level === 'ad' ? [...base, 'video_watched_2s'] : base;
}
