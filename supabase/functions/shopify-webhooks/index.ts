// POST from Shopify (no JWT): orders/create, orders/updated, app/uninstalled,
// and the mandatory GDPR topics. The X-Shopify-Hmac-Sha256 header (base64
// HMAC of the raw body with the client secret) authenticates every call.
// All handlers are idempotent: orders upsert on their unique key, so a
// redelivered webhook never counts an order twice.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.119.0';
import { adminClient, env, HttpError, json, serve } from '../_shared/http.ts';
import { hmacSha256Base64, mapLineItems, mapOrder, normalizeShopDomain, timingSafeEqualHex, type ShopifyOrder } from '../_shared/shopify.ts';

async function upsertOrder(admin: SupabaseClient, shop: string, order: ShopifyOrder) {
  // The shop header tells us which connection (and workspace) this order belongs to.
  const { data: conn } = await admin
    .from('shopify_connections')
    .select('workspace_id')
    .eq('shop_domain', shop)
    .is('uninstalled_at', null)
    .maybeSingle();
  if (!conn) return; // unknown or uninstalled shop: nothing to write

  const row = { ...mapOrder(order), workspace_id: conn.workspace_id, shop_domain: shop, synced_at: new Date().toISOString() };
  const { error } = await admin.from('shopify_orders').upsert(row, { onConflict: 'workspace_id,shop_domain,shopify_order_id' });
  if (error) throw error;

  const items = mapLineItems(order).map((li) => ({ ...li, workspace_id: conn.workspace_id, shop_domain: shop }));
  if (items.length) {
    const { error: liErr } = await admin
      .from('shopify_line_items')
      .upsert(items, { onConflict: 'workspace_id,shop_domain,shopify_order_id,shopify_line_item_id' });
    if (liErr) throw liErr;
  }
}

serve(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');

  const raw = await req.arrayBuffer();
  const secret = env('SHOPIFY_CLIENT_SECRET');
  const sent = req.headers.get('X-Shopify-Hmac-Sha256') ?? '';
  const expected = await hmacSha256Base64(secret, raw);
  if (!sent || !timingSafeEqualHex(sent, expected)) throw new HttpError(401, 'bad_hmac');

  const topic = req.headers.get('X-Shopify-Topic') ?? '';
  let shop: string;
  try {
    shop = normalizeShopDomain(req.headers.get('X-Shopify-Shop-Domain') ?? '');
  } catch {
    throw new HttpError(400, 'invalid_shop_domain');
  }

  const admin = adminClient();

  switch (topic) {
    case 'orders/create':
    case 'orders/updated': {
      const order = JSON.parse(new TextDecoder().decode(raw)) as ShopifyOrder;
      await upsertOrder(admin, shop, order);
      break;
    }
    case 'app/uninstalled': {
      // Keep the row (and orders) but stop syncing; reconnecting revives it.
      await admin
        .from('shopify_connections')
        .update({ uninstalled_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('shop_domain', shop);
      break;
    }
    case 'customers/data_request':
    case 'customers/redact':
      // We store no customer personal data (Level 1 orders only, no Level 2
      // fields): nothing to produce or erase per customer. Acknowledge.
      break;
    case 'shop/redact': {
      // Shop asked for its data to be erased: drop orders, line items and the connection.
      await admin.from('shopify_line_items').delete().eq('shop_domain', shop);
      await admin.from('shopify_orders').delete().eq('shop_domain', shop);
      await admin.from('shopify_connections').delete().eq('shop_domain', shop);
      break;
    }
    default:
      // Unknown topics are acknowledged so Shopify does not retry forever.
      break;
  }

  return json({ ok: true });
});
