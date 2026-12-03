// POST { shop, workspace_id? } with the user's JWT -> { authorize_url }.
// The SPA redirects the browser there; Shopify returns to shopify-oauth-callback.
// Connecting a shop stores a token for the whole workspace: owner/admin only,
// and the workspace's plan must include the 'shopify' feature.
import { adminClient, env, HttpError, json, loadSubscription, readJson, requireEditor, requireUser, resolveWorkspace, serve } from '../_shared/http.ts';
import { isSubscriptionActive } from '../_shared/period.ts';
import { normalizeShopDomain, SHOPIFY_SCOPES, shopifyAuthorizeUrl, signState } from '../_shared/shopify.ts';

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const admin = adminClient();
  const user = await requireUser(req, admin);
  const body = await readJson<{ shop?: string; workspace_id?: string }>(req);
  if (!body.shop) throw new HttpError(400, 'missing_shop');

  let shop: string;
  try {
    shop = normalizeShopDomain(body.shop);
  } catch {
    throw new HttpError(400, 'invalid_shop_domain', 'Use the shop’s myshopify.com domain, e.g. brand.myshopify.com');
  }

  const { workspaceId, role } = await resolveWorkspace(admin, user.id, body.workspace_id);
  requireEditor(role);

  const sub = await loadSubscription(admin, workspaceId);
  if (!sub || !isSubscriptionActive(sub.status, sub.current_period_end ? new Date(sub.current_period_end) : null, new Date())) {
    throw new HttpError(402, 'subscription_inactive');
  }
  if (!sub.plans.features.includes('shopify')) throw new HttpError(403, 'plan_upgrade_required', 'Shopify connection needs the Growth plan or above.');

  const clientId = env('SHOPIFY_CLIENT_ID');
  const clientSecret = env('SHOPIFY_CLIENT_SECRET');
  const redirectUri = `${env('SUPABASE_URL').replace(/\/$/, '')}/functions/v1/shopify-oauth-callback`;
  const state = await signState(workspaceId, clientSecret);

  return json({ authorize_url: shopifyAuthorizeUrl(shop, clientId, redirectUri, state), shop, scopes: SHOPIFY_SCOPES });
});
