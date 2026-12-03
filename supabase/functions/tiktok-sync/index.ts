// Pull the last 30 days of daily TikTok insights (campaign + ad level) for
// the workspace's selected TikTok advertisers into insights_daily (channel
// 'tiktok'), plus campaign/ad metadata. Mirrors meta-sync.
//
// Auth (deployed with verify_jwt=false, checked here instead):
//   * user JWT  -> syncs that user's workspace (body.workspace_id optional)
//   * header x-cron-secret == CRON_SECRET -> syncs every connected workspace
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.119.0';
import { HttpError, adminClient, json, loadSubscription, requireUser, resolveWorkspace, serve } from '../_shared/http.ts';
import { lastNDaysRange } from '../_shared/meta.ts';
import { isSubscriptionActive } from '../_shared/period.ts';
import {
  TIKTOK_API_BASE,
  TIKTOK_SYNC_DAYS,
  mapTikTokReportRow,
  mapTikTokStatus,
  tiktokAdFormat,
  tiktokDailyBudget,
  tiktokReportMetrics,
  type TikTokReportRow,
} from '../_shared/tiktok.ts';

const CHUNK = 500;

interface AccountRow {
  id: string;
  meta_account_id: string; // TikTok advertiser_id for channel='tiktok'
  currency: string;
}

// VERIFY: TikTok open API envelope {code, message, data:{list:[...]}}; Access-Token header.
async function tiktokGet<T>(path: string, params: Record<string, string>, token: string): Promise<T[]> {
  const q = new URLSearchParams(params);
  const res = await fetch(`${TIKTOK_API_BASE}${path}?${q.toString()}`, {
    headers: { 'Access-Token': token },
  });
  const json = (await res.json()) as { code?: number; message?: string; data?: { list?: T[] } };
  if (!res.ok || (json.code !== undefined && json.code !== 0)) {
    throw new Error(`tiktok_api:${json.message ?? res.status}`);
  }
  return json.data?.list ?? [];
}

async function upsertChunks(admin: SupabaseClient, table: string, rows: Record<string, unknown>[], onConflict: string) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const { error } = await admin.from(table).upsert(rows.slice(i, i + CHUNK), { onConflict });
    if (error) throw error;
  }
}

async function syncAccount(admin: SupabaseClient, workspaceId: string, acc: AccountRow, token: string) {
  const { since, until } = lastNDaysRange(new Date(), TIKTOK_SYNC_DAYS);
  const advertiser = acc.meta_account_id;

  // VERIFY: /campaign/get/ fields (operation_status, budget_mode) and /ad/get/ (image_mode).
  const campaigns = await tiktokGet<{
    campaign_id?: string; campaign_name?: string; objective_type?: string; operation_status?: string; budget?: number; budget_mode?: string;
  }>('/campaign/get/', { advertiser_id: advertiser, fields: JSON.stringify(['campaign_id', 'campaign_name', 'objective_type', 'operation_status', 'budget', 'budget_mode']), page_size: '1000' }, token);
  await upsertChunks(
    admin,
    'campaigns',
    campaigns
      .filter((c) => c.campaign_id)
      .map((c) => ({
        workspace_id: workspaceId,
        channel: 'tiktok',
        meta_campaign_id: c.campaign_id!,
        ad_account_id: acc.id,
        name: c.campaign_name ?? c.campaign_id!,
        objective: c.objective_type ?? null,
        status: mapTikTokStatus(c.operation_status),
        daily_budget: tiktokDailyBudget(c.budget, c.budget_mode),
        updated_at: new Date().toISOString(),
      })),
    'workspace_id,channel,meta_campaign_id',
  );

  const ads = await tiktokGet<{ ad_id?: string; ad_name?: string; campaign_id?: string; image_mode?: string }>(
    '/ad/get/',
    { advertiser_id: advertiser, fields: JSON.stringify(['ad_id', 'ad_name', 'campaign_id', 'image_mode']), page_size: '1000' },
    token,
  );
  await upsertChunks(
    admin,
    'ads',
    ads
      .filter((a) => a.ad_id && a.campaign_id)
      .map((a) => ({
        workspace_id: workspaceId,
        channel: 'tiktok',
        meta_ad_id: a.ad_id!,
        meta_campaign_id: a.campaign_id!,
        ad_account_id: acc.id,
        name: a.ad_name ?? a.ad_id!,
        format: tiktokAdFormat(a.image_mode),
        updated_at: new Date().toISOString(),
      })),
    'workspace_id,channel,meta_ad_id',
  );

  // VERIFY: /report/integrated/get/ params report_type/data_level/dimensions/metrics.
  let rowsWritten = 0;
  for (const level of ['campaign', 'ad'] as const) {
    const raw = await tiktokGet<TikTokReportRow>(
      '/report/integrated/get/',
      {
        advertiser_id: advertiser,
        report_type: 'BASIC',
        data_level: level === 'ad' ? 'AUCTION_AD' : 'AUCTION_CAMPAIGN',
        dimensions: JSON.stringify(level === 'ad' ? ['ad_id', 'stat_time_day'] : ['campaign_id', 'stat_time_day']),
        metrics: JSON.stringify(tiktokReportMetrics(level)),
        start_date: since,
        end_date: until,
        page_size: '1000',
      },
      token,
    );
    const rows = raw
      .map((r) => mapTikTokReportRow(r, level))
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .map((r) => ({ ...r, workspace_id: workspaceId, channel: 'tiktok', ad_account_id: acc.id, currency: acc.currency, fetched_at: new Date().toISOString() }));
    await upsertChunks(admin, 'insights_daily', rows, 'workspace_id,channel,level,campaign_id,ad_id,date');
    rowsWritten += rows.length;
  }

  await admin.from('ad_accounts').update({ last_synced_at: new Date().toISOString(), last_sync_error: null }).eq('id', acc.id);
  return { campaigns: campaigns.length, ads: ads.length, rows: rowsWritten };
}

async function syncWorkspace(admin: SupabaseClient, workspaceId: string) {
  const sub = await loadSubscription(admin, workspaceId);
  if (!sub || !isSubscriptionActive(sub.status, sub.current_period_end ? new Date(sub.current_period_end) : null, new Date())) {
    return { workspace_id: workspaceId, skipped: 'subscription_inactive' };
  }
  if (!sub.plans.features.includes('tiktok')) return { workspace_id: workspaceId, skipped: 'plan_upgrade_required' };

  const { data: conn } = await admin.from('tiktok_connections').select('access_token, expires_at').eq('workspace_id', workspaceId).maybeSingle();
  if (!conn) return { workspace_id: workspaceId, skipped: 'not_connected' };
  if (conn.expires_at && new Date(conn.expires_at) < new Date()) return { workspace_id: workspaceId, skipped: 'token_expired' };

  const { data: accounts, error } = await admin
    .from('ad_accounts')
    .select('id, meta_account_id, currency')
    .eq('workspace_id', workspaceId)
    .eq('channel', 'tiktok')
    .eq('selected', true);
  if (error) throw error;

  const results = [];
  for (const acc of accounts ?? []) {
    try {
      results.push({ account: acc.meta_account_id, ...(await syncAccount(admin, workspaceId, acc, conn.access_token)) });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await admin.from('ad_accounts').update({ last_sync_error: msg.slice(0, 200) }).eq('id', acc.id);
      results.push({ account: acc.meta_account_id, error: msg });
    }
  }
  return { workspace_id: workspaceId, results };
}

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const admin = adminClient();

  const cronSecret = Deno.env.get('CRON_SECRET');
  if (cronSecret && req.headers.get('x-cron-secret') === cronSecret) {
    const { data: conns } = await admin.from('tiktok_connections').select('workspace_id');
    const out = [];
    for (const c of conns ?? []) out.push(await syncWorkspace(admin, c.workspace_id as string));
    return json({ workspaces: out.length, results: out });
  }

  const user = await requireUser(req, admin);
  const body = (await req.json().catch(() => ({}))) as { workspace_id?: string };
  const { workspaceId } = await resolveWorkspace(admin, user.id, body.workspace_id);
  return json(await syncWorkspace(admin, workspaceId));
});
