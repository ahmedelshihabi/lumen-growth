// GET redirect from TikTok for Business after the user approves access.
// No user JWT (browser redirect): the signed `state` binds the grant to the
// workspace that started it (15-minute window). Exchanges auth_code for
// access + refresh tokens, stores them (service-role only table), upserts the
// advertiser accounts the token can see, then redirects to the SPA.
import { adminClient, env, HttpError, serve } from '../_shared/http.ts';
import { verifyState } from '../_shared/shopify.ts';
import { TIKTOK_API_BASE } from '../_shared/tiktok.ts';

function redirect(status: 'connected' | 'error', params: Record<string, string>): Response {
  const base = env('APP_URL').replace(/\/$/, '');
  const q = new URLSearchParams({ tiktok: status, ...params });
  return new Response(null, { status: 302, headers: { Location: `${base}/app/connect?${q.toString()}` } });
}

// VERIFY: response envelope { code, message, data: {...} } on TikTok open API.
async function tiktokPost<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${TIKTOK_API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as { code?: number; data?: T };
  if (!res.ok || (json.code !== undefined && json.code !== 0) || !json.data) throw new Error(`tiktok_api_${path}`);
  return json.data;
}

interface TokenData {
  access_token?: string;
  refresh_token?: string;
  access_token_expires_in?: number;
  refresh_token_expires_in?: number;
  open_id?: string;
  advertiser_ids?: string[];
  scope?: string | string[];
}

interface AdvertiserInfo {
  advertiser_id?: string;
  advertiser_name?: string;
  currency?: string;
  timezone?: string;
}

serve(async (req) => {
  if (req.method !== 'GET') throw new HttpError(405, 'method_not_allowed');
  const url = new URL(req.url);
  const appId = env('TIKTOK_APP_ID');
  const secret = env('TIKTOK_APP_SECRET');

  const state = url.searchParams.get('state') ? await verifyState(url.searchParams.get('state')!, secret) : null;
  if (!state) return redirect('error', { reason: 'state' });
  const authCode = url.searchParams.get('auth_code');
  if (!authCode) return redirect('error', { reason: 'missing_code' });

  // VERIFY: POST /oauth2/access_token/ {app_id, secret, auth_code}.
  let token: TokenData;
  try {
    token = await tiktokPost<TokenData>('/oauth2/access_token/', { app_id: appId, secret, auth_code: authCode });
  } catch {
    return redirect('error', { reason: 'token_exchange' });
  }
  if (!token.access_token || !token.open_id) return redirect('error', { reason: 'token_exchange' });

  const now = Date.now();
  const admin = adminClient();
  const { error: connErr } = await admin.from('tiktok_connections').upsert(
    {
      workspace_id: state.workspaceId,
      open_id: token.open_id,
      access_token: token.access_token,
      refresh_token: token.refresh_token ?? null,
      expires_at: token.access_token_expires_in ? new Date(now + token.access_token_expires_in * 1000).toISOString() : null,
      refresh_expires_at: token.refresh_token_expires_in ? new Date(now + token.refresh_token_expires_in * 1000).toISOString() : null,
      scopes: Array.isArray(token.scope) ? token.scope : typeof token.scope === 'string' ? token.scope.split(',').filter(Boolean) : [],
      updated_at: new Date(now).toISOString(),
    },
    { onConflict: 'workspace_id' },
  );
  if (connErr) throw connErr;

  // Advertiser accounts this token can see -> ad_accounts (channel tiktok).
  // VERIFY: GET /oauth2/advertiser/get/ with Access-Token header.
  try {
    const res = await fetch(`${TIKTOK_API_BASE}/oauth2/advertiser/get/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Access-Token': token.access_token },
      body: JSON.stringify({ app_id: appId, secret }),
    });
    const json = (await res.json()) as { code?: number; data?: { list?: AdvertiserInfo[] } };
    const list = json.data?.list ?? [];
    if (list.length) {
      const { error } = await admin.from('ad_accounts').upsert(
        list.map((a) => ({
          workspace_id: state.workspaceId,
          channel: 'tiktok',
          meta_account_id: a.advertiser_id ?? '',
          name: a.advertiser_name ?? a.advertiser_id ?? 'TikTok advertiser',
          currency: a.currency ?? 'USD',
          timezone: a.timezone ?? 'UTC',
        })),
        { onConflict: 'workspace_id,channel,meta_account_id' },
      );
      if (error) throw error;
    }
  } catch (e) {
    // Account listing failing does not fail the connection; the user can reconnect.
    console.error('tiktok advertiser list failed', e);
  }

  return redirect('connected', {});
});
