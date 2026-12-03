// Pure aggregation for the client shared-report payload. Unit tested in
// report.test.ts; the shared-report Edge Function only reads tables and
// passes rows here. No PII: campaign/ad names and totals only.

export interface ReportInsightRow {
  date: string;
  channel: string;
  campaign_id: string;
  ad_id?: string;
  spend: number | string;
  impressions: number | string;
  clicks: number | string;
  conversions: number | string;
  revenue: number | string;
}

export interface ReportCampaignMeta {
  meta_campaign_id: string;
  channel: string;
  name: string;
  status: string | null;
}

export interface ReportAdMeta {
  meta_ad_id: string;
  channel: string;
  name: string;
  format: string | null;
}

export interface ReportOrderRow {
  total_price: number | string;
  currency: string | null;
  cancelled_at: string | null;
  test: boolean;
}

const n = (v: number | string | null | undefined) => (v === null || v === undefined ? 0 : Number(v));
const r2 = (v: number) => Math.round(v * 100) / 100;
const rate = (a: number, b: number) => (b > 0 ? r2(a / b) : null);

export interface ReportKpis {
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  revenue: number;
  roas: number | null;
  ctr: number | null;
  cpa: number | null;
}

export interface ReportPayload {
  range: { start: string; end: string };
  kpis: ReportKpis;
  daily: { date: string; spend: number; revenue: number; conversions: number }[];
  campaigns: { name: string; channel: string; status: string; spend: number; clicks: number; conversions: number; revenue: number; roas: number | null }[];
  creatives: { name: string; channel: string; format: string; spend: number; clicks: number; conversions: number; revenue: number; roas: number | null }[];
  shopify: { orders: number; revenue: number; currency: string; store_roas: number | null } | null;
}

function kpisOf(rows: readonly ReportInsightRow[]): ReportKpis {
  let spend = 0, impressions = 0, clicks = 0, conversions = 0, revenue = 0;
  for (const r of rows) {
    spend += n(r.spend);
    impressions += n(r.impressions);
    clicks += n(r.clicks);
    conversions += n(r.conversions);
    revenue += n(r.revenue);
  }
  return { spend: r2(spend), impressions, clicks, conversions, revenue: r2(revenue), roas: rate(revenue, spend), ctr: rate(clicks, impressions), cpa: rate(spend, conversions) };
}

/** Aggregate a 30-day insights window + optional Shopify orders into the
 *  payload the shared report page renders. `orders` counts each order once
 *  (cancelled and test orders excluded), matching Store ROAS in the app. */
export function buildReport(
  campaignRows: readonly ReportInsightRow[],
  adRows: readonly ReportInsightRow[],
  campaignMeta: readonly ReportCampaignMeta[],
  adMeta: readonly ReportAdMeta[],
  orders: readonly ReportOrderRow[],
  start: string,
  end: string,
): ReportPayload {
  const inRange = campaignRows.filter((r) => r.date >= start && r.date <= end);
  const inRangeAds = adRows.filter((r) => r.date >= start && r.date <= end);

  const dailyMap = new Map<string, { spend: number; revenue: number; conversions: number }>();
  for (const r of inRange) {
    const d = dailyMap.get(r.date) ?? { spend: 0, revenue: 0, conversions: 0 };
    d.spend += n(r.spend);
    d.revenue += n(r.revenue);
    d.conversions += n(r.conversions);
    dailyMap.set(r.date, d);
  }
  const daily = [...dailyMap.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, d]) => ({ date, spend: r2(d.spend), revenue: r2(d.revenue), conversions: d.conversions }));

  const metaOf = new Map(campaignMeta.map((c) => [`${c.channel}:${c.meta_campaign_id}`, c]));
  const byCampaign = new Map<string, { spend: number; clicks: number; conversions: number; revenue: number }>();
  for (const r of inRange) {
    const k = `${r.channel}:${r.campaign_id}`;
    const t = byCampaign.get(k) ?? { spend: 0, clicks: 0, conversions: 0, revenue: 0 };
    t.spend += n(r.spend);
    t.clicks += n(r.clicks);
    t.conversions += n(r.conversions);
    t.revenue += n(r.revenue);
    byCampaign.set(k, t);
  }
  const campaigns = [...byCampaign.entries()]
    .map(([k, t]) => {
      const meta = metaOf.get(k);
      return {
        name: meta?.name ?? k,
        channel: meta?.channel ?? k.split(':')[0],
        status: meta?.status ?? 'UNKNOWN',
        spend: r2(t.spend),
        clicks: t.clicks,
        conversions: t.conversions,
        revenue: r2(t.revenue),
        roas: rate(t.revenue, t.spend),
      };
    })
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 10);

  const adMetaOf = new Map(adMeta.map((a) => [`${a.channel}:${a.meta_ad_id}`, a]));
  const byAd = new Map<string, { spend: number; clicks: number; conversions: number; revenue: number }>();
  for (const r of inRangeAds) {
    const k = `${r.channel}:${r.ad_id ?? ''}`;
    const t = byAd.get(k) ?? { spend: 0, clicks: 0, conversions: 0, revenue: 0 };
    t.spend += n(r.spend);
    t.clicks += n(r.clicks);
    t.conversions += n(r.conversions);
    t.revenue += n(r.revenue);
    byAd.set(k, t);
  }
  const creatives = [...byAd.entries()]
    .map(([k, t]) => {
      const meta = adMetaOf.get(k);
      return {
        name: meta?.name ?? k,
        channel: meta?.channel ?? k.split(':')[0],
        format: meta?.format ?? 'image',
        spend: r2(t.spend),
        clicks: t.clicks,
        conversions: t.conversions,
        revenue: r2(t.revenue),
        roas: rate(t.revenue, t.spend),
      };
    })
    .sort((a, b) => b.spend - a.spend)
    .slice(0, 5);

  const real = orders.filter((o) => !o.cancelled_at && !o.test);
  const orderRevenue = r2(real.reduce((s, o) => s + n(o.total_price), 0));
  const kpis = kpisOf(inRange);
  const shopify = real.length
    ? { orders: real.length, revenue: orderRevenue, currency: real[0].currency ?? 'USD', store_roas: rate(orderRevenue, kpis.spend) }
    : null;

  return { range: { start, end }, kpis, daily, campaigns, creatives, shopify };
}
