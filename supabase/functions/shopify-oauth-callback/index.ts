// GET redirect from Shopify after the merchant approves the install.
// No user JWT (browser redirect): the signed `state` binds the install to the
// workspace that started it (15-minute window), and Shopify's `hmac` proves
// the callback itself. Exchanges the code for an offline access token, stores
// it (service-role only table), registers webhooks, then redirects to the SPA.
import { adminClient, env, HttpError, serve } from '../_shared/http.ts';
import {
  adminApiBase,
  buildOAuthHmacMessage,
  hmacSha256Hex,
  normalizeShopDomain,
  timingSafeEqualHex,
  verifyState,
} from '../_shared/shopify.ts';

const WEBHOOK_TOPICS = ['orders/create', 'orders/updated', 'app/uninstalled'];

function redirect(status: 'connected' | 'error', params: Record<string, string>): Response {
  const base = env('APP_URL').replace(/\/$/, '');
  const q = new URLSearchParams({ shopify: status, ...params });
  return new Response(null, { status: 302, headers: { Location: `${base}/app/connect?${q.toString()}` } });
}

serve(async (req) => {
  if (req.method !== 'GET') throw new HttpError(405, 'method_not_allowed');
  const url = new URL(req.url);
  const params = Object.fromEntries(url.searchParams.entries());
  const clientSecret = env('SHOPIFY_CLIENT_SECRET');

  let shop: string;
  try {
    shop = normalizeShopDomain(params.shop ?? '');
  } catch {
    throw new HttpError(400, 'invalid_shop_domain');
  }

  // 1) Shopify's own signature over the query params.
  const message = buildOAuthHmacMessage(params);
  const expected = await hmacSha256Hex(clientSecret, message);
  if (!params.hmac || !timingSafeEqualHex(params.hmac, expected)) throw new HttpError(401, 'bad_hmac');

  // 2) Our signed state binds this install to a workspace.
  const state = params.state ? await verifyState(params.state, clientSecret) : null;
  if (!state) return redirect('error', { reason: 'state' });
  if (!params.code) return redirect('error', { reason: 'missing_code' });

  // 3) code -> offline access token.
  // VERIFY: POST https://{shop}/admin/oauth/access_token {client_id, client_secret, code}
  const tokenRes = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: env('SHOPIFY_CLIENT_ID'), client_secret: clientSecret, code: params.code }),
  });
  if (!tokenRes.ok) return redirect('error', { reason: 'token_exchange' });
  const tokenBody = (await tokenRes.json()) as { access_token?: string; scope?: string };
  if (!tokenBody.access_token) return redirect('error', { reason: 'token_exchange' });

  const admin = adminClient();
  const { error: connErr } = await admin.from('shopify_connections').upsert(
    {
      workspace_id: state.workspaceId,
      shop_domain: shop,
      access_token: tokenBody.access_token,
      scopes: (tokenBody.scope ?? '').split(',').filter(Boolean),
      uninstalled_at: null,
      backfill_done: false,
      last_sync_error: null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'workspace_id,shop_domain' },
  );
  if (connErr) throw connErr;

  // 4) Webhooks for near-real-time orders + uninstall tracking. Create only the
  // missing topics so reinstalls stay idempotent.
  const hookBase = `${env('SUPABASE_URL').replace(/\/$/, '')}/functions/v1/shopify-webhooks`;
  try {
    const listRes = await fetch(`${adminApiBase(shop)}/webhooks.json`, {
      headers: { 'X-Shopify-Access-Token': tokenBody.access_token },
    });
    const existing = listRes.ok
      ? (((await listRes.json()) as { webhooks?: { address?: string; topic?: string }[] }).webhooks ?? [])
      : [];
    for (const topic of WEBHOOK_TOPICS) {
      const found = existing.some((w) => w.topic === topic && w.address === hookBase);
      if (found) continue;
      await fetch(`${adminApiBase(shop)}/webhooks.json`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': tokenBody.access_token },
        body: JSON.stringify({ webhook: { topic, address: hookBase, format: 'json' } }),
      });
    }
  } catch (e) {
    // Webhook registration failing does not fail the install; the scheduled sync still works.
    console.error('webhook registration failed', e);
  }

  return redirect('connected', { shop });
});
