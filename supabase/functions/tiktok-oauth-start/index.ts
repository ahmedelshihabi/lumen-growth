// POST { workspace_id? } with the user's JWT -> { authorize_url }.
// Mirrors shopify-oauth-start: connecting TikTok is owner/admin only and the
// workspace plan must include the 'tiktok' feature (Growth and above).
import { adminClient, env, HttpError, json, loadSubscription, readJson, requireEditor, requireUser, resolveWorkspace, serve } from '../_shared/http.ts';
import { isSubscriptionActive } from '../_shared/period.ts';
import { signState } from '../_shared/shopify.ts';
import { tiktokAuthorizeUrl, TIKTOK_SCOPES } from '../_shared/tiktok.ts';

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const admin = adminClient();
  const user = await requireUser(req, admin);
  const body = await readJson<{ workspace_id?: string }>(req);

  const { workspaceId, role } = await resolveWorkspace(admin, user.id, body.workspace_id);
  requireEditor(role);

  const sub = await loadSubscription(admin, workspaceId);
  if (!sub || !isSubscriptionActive(sub.status, sub.current_period_end ? new Date(sub.current_period_end) : null, new Date())) {
    throw new HttpError(402, 'subscription_inactive');
  }
  if (!sub.plans.features.includes('tiktok')) throw new HttpError(403, 'plan_upgrade_required', 'TikTok connection needs the Growth plan or above.');

  const appId = env('TIKTOK_APP_ID');
  const secret = env('TIKTOK_APP_SECRET');
  const redirectUri = `${env('SUPABASE_URL').replace(/\/$/, '')}/functions/v1/tiktok-oauth-callback`;
  const state = await signState(workspaceId, secret);

  return json({ authorize_url: tiktokAuthorizeUrl(appId, redirectUri, state), scopes: TIKTOK_SCOPES });
});
