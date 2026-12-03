// GET /shared-report?token=... -> the read-only client report payload.
// Public by design (verify_jwt=false): the unguessable 48-hex token in the
// link is the credential. Revoked or expired links return 410. The payload
// is aggregates only: campaign/ad names and totals, no tokens, no member
// data, no customer PII.
import { adminClient, json, serve } from '../_shared/http.ts';
import { lastNDaysRange } from '../_shared/meta.ts';
import { buildReport } from '../_shared/report.ts';

serve(async (req) => {
  if (req.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
  const token = new URL(req.url).searchParams.get('token') ?? '';
  if (!/^[a-f0-9]{32,128}$/.test(token)) return json({ error: 'invalid_token' }, 400);

  const admin = adminClient();
  const { data: link } = await admin
    .from('report_links')
    .select('workspace_id, label, created_at, expires_at, revoked_at, workspaces ( name )')
    .eq('token', token)
    .maybeSingle();
  if (!link) return json({ error: 'not_found' }, 404);
  const now = new Date();
  if (link.revoked_at || (link.expires_at && new Date(link.expires_at as string) < now)) return json({ error: 'gone' }, 410);

  const workspaceId = link.workspace_id as string;
  const { since, until } = lastNDaysRange(now, 30);

  const [campaignRows, adRows, campaignMeta, adMeta, orders] = await Promise.all([
    admin
      .from('insights_daily')
      .select('date, channel, campaign_id, spend, impressions, clicks, conversions, revenue')
      .eq('workspace_id', workspaceId)
      .eq('level', 'campaign')
      .gte('date', since)
      .lte('date', until),
    admin
      .from('insights_daily')
      .select('date, channel, campaign_id, ad_id, spend, impressions, clicks, conversions, revenue')
      .eq('workspace_id', workspaceId)
      .eq('level', 'ad')
      .gte('date', since)
      .lte('date', until),
    admin.from('campaigns').select('meta_campaign_id, channel, name, status').eq('workspace_id', workspaceId),
    admin.from('ads').select('meta_ad_id, channel, name, format').eq('workspace_id', workspaceId),
    admin
      .from('shopify_orders')
      .select('total_price, currency, cancelled_at, test')
      .eq('workspace_id', workspaceId)
      .gte('ordered_at', new Date(`${since}T00:00:00Z`).toISOString()),
  ]);
  for (const r of [campaignRows, adRows, campaignMeta, adMeta, orders]) if (r.error) throw r.error;

  return json({
    workspace_name: (link.workspaces as { name?: string } | null)?.name ?? '',
    label: link.label,
    generated_at: now.toISOString(),
    ...buildReport(campaignRows.data ?? [], adRows.data ?? [], campaignMeta.data ?? [], adMeta.data ?? [], orders.data ?? [], since, until),
  });
});
