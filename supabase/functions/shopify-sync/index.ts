// Pull Shopify orders into shopify_orders (+ line items).
//
// Auth (deployed with --no-verify-jwt, checked here instead):
//   * user JWT  -> syncs that user's workspace (body.workspace_id optional)
//   * header x-cron-secret == CRON_SECRET -> syncs every active connection
//
// First sync backfills SHOPIFY_BACKFILL_DAYS days; later syncs are incremental
// on updated_at with a small overlap so late changes still land. Upserts on
// the unique key mean an order is counted once, however often it syncs.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.119.0';
import { HttpError, adminClient, env, json, requireUser, resolveWorkspace, serve, readJson } from '../_shared/http.ts';
import {
  adminApiBase,
  mapLineItems,
  mapOrder,
  matchAttribution,
  nextPageInfo,
  SHOPIFY_BACKFILL_DAYS,
  type ShopifyOrder,
} from '../_shared/shopify.ts';

const PAGE_LIMIT = 250;
const MAX_PAGES = 200;
const OVERLAP_MINUTES = 10;

interface ConnectionRow {
  id: string;
  workspace_id: string;
  shop_domain: string;
  access_token: string;
  backfill_done: boolean;
  last_synced_at: string | null;
}

async function fetchOrdersPage(
  shop: string,
  token: string,
  params: URLSearchParams,
): Promise<{ orders: ShopifyOrder[]; next: string | null }> {
  // VERIFY: GET /admin/api/{v}/orders.json?status=any&limit=250 + Link: rel="next" pagination.
  const res = await fetch(`${adminApiBase(shop)}/orders.json?${params.toString()}`, {
    headers: { 'X-Shopify-Access-Token': token },
  });
  if (res.status === 429) throw new HttpError(429, 'shopify_rate_limited');
  if (!res.ok) throw new HttpError(502, 'shopify_api_error', `orders.json returned ${res.status}`);
  const body = (await res.json()) as { orders?: ShopifyOrder[] };
  return { orders: body.orders ?? [], next: nextPageInfo(res.headers.get('Link')) };
}

async function knownMetaIds(admin: SupabaseClient, workspaceId: string): Promise<{ campaigns: Set<string>; ads: Set<string> }> {
  const [c, a] = await Promise.all([
    admin.from('campaigns').select('meta_campaign_id').eq('workspace_id', workspaceId).eq('channel', 'meta'),
    admin.from('ads').select('meta_ad_id').eq('workspace_id', workspaceId).eq('channel', 'meta'),
  ]);
  return {
    campaigns: new Set(((c.data ?? []) as { meta_campaign_id: string }[]).map((r) => r.meta_campaign_id)),
    ads: new Set(((a.data ?? []) as { meta_ad_id: string }[]).map((r) => r.meta_ad_id)),
  };
}

async function syncConnection(admin: SupabaseClient, conn: ConnectionRow): Promise<number> {
  const meta = await knownMetaIds(admin, conn.workspace_id);
  const base = new URLSearchParams({ status: 'any', limit: String(PAGE_LIMIT) });
  if (conn.backfill_done && conn.last_synced_at) {
    const since = new Date(new Date(conn.last_synced_at).getTime() - OVERLAP_MINUTES * 60_000);
    base.set('updated_at_min', since.toISOString());
  } else {
    const since = new Date(Date.now() - SHOPIFY_BACKFILL_DAYS * 24 * 60 * 60_000);
    base.set('created_at_min', since.toISOString());
  }

  let written = 0;
  let pageInfo: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams(base);
    if (pageInfo) {
      // Cursor pages only accept page_info + limit.
      params.delete('status');
      params.delete('updated_at_min');
      params.delete('created_at_min');
      params.set('page_info', pageInfo);
    }
    const { orders, next } = await fetchOrdersPage(conn.shop_domain, conn.access_token, params);
    if (!orders.length) break;

    const rows = orders.map((o) => {
      const row = mapOrder(o);
      const attr = matchAttribution(row, meta.campaigns, meta.ads);
      return {
        ...row,
        ...attr,
        workspace_id: conn.workspace_id,
        shop_domain: conn.shop_domain,
        synced_at: new Date().toISOString(),
      };
    });
    const { error } = await admin.from('shopify_orders').upsert(rows, { onConflict: 'workspace_id,shop_domain,shopify_order_id' });
    if (error) throw error;

    const items = orders.flatMap((o) => mapLineItems(o).map((li) => ({ ...li, workspace_id: conn.workspace_id, shop_domain: conn.shop_domain })));
    if (items.length) {
      const { error: liErr } = await admin
        .from('shopify_line_items')
        .upsert(items, { onConflict: 'workspace_id,shop_domain,shopify_order_id,shopify_line_item_id' });
      if (liErr) throw liErr;
    }

    written += orders.length;
    if (!next) break;
    pageInfo = next;
  }

  await admin
    .from('shopify_connections')
    .update({ backfill_done: true, last_synced_at: new Date().toISOString(), last_sync_error: null, updated_at: new Date().toISOString() })
    .eq('id', conn.id);
  return written;
}

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const admin = adminClient();

  const cronSecret = Deno.env.get('CRON_SECRET');
  const sentCron = req.headers.get('x-cron-secret');
  let workspaceId: string | null = null;

  if (cronSecret && sentCron === cronSecret) {
    // cron: all workspaces
  } else {
    const user = await requireUser(req, admin);
    const body = await readJson<{ workspace_id?: string }>(req).catch(() => ({}) as { workspace_id?: string });
    workspaceId = (await resolveWorkspace(admin, user.id, body.workspace_id)).workspaceId;
  }

  let q = admin
    .from('shopify_connections')
    .select('id, workspace_id, shop_domain, access_token, backfill_done, last_synced_at')
    .is('uninstalled_at', null);
  if (workspaceId) q = q.eq('workspace_id', workspaceId);
  const { data: conns, error } = await q;
  if (error) throw error;

  const results: Record<string, unknown>[] = [];
  for (const conn of (conns ?? []) as ConnectionRow[]) {
    try {
      const written = await syncConnection(admin, conn);
      results.push({ shop: conn.shop_domain, ok: true, orders: written });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await admin
        .from('shopify_connections')
        .update({ last_sync_error: message.slice(0, 500), updated_at: new Date().toISOString() })
        .eq('id', conn.id);
      results.push({ shop: conn.shop_domain, ok: false, error: message });
    }
  }

  return json({ results });
});
