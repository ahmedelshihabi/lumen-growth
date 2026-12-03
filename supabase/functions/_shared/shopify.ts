/**
 * Shopify Admin API constants and pure helpers (no I/O). Imported by the
 * Shopify Edge Functions and (for the OAuth scope list) by tests.
 */

// Pinned to the webhook API version selected in the Dev Dashboard.
// VERIFY: bump deliberately when the dashboard version changes and re-test.
export const SHOPIFY_API_VERSION = '2026-10';
export const SHOPIFY_SCOPES = ['read_orders', 'read_products'];

// How far back the first sync pulls orders.
export const SHOPIFY_BACKFILL_DAYS = 90;

export interface ShopifyOrder {
  id: number;
  order_number?: number;
  name?: string;
  created_at: string;
  updated_at?: string;
  cancelled_at?: string | null;
  financial_status?: string;
  currency?: string;
  total_price?: string;
  subtotal_price?: string;
  test?: boolean;
  landing_site?: string | null;
  referring_site?: string | null;
  line_items?: ShopifyLineItem[];
}

export interface ShopifyLineItem {
  id: number;
  product_id?: number | null;
  variant_id?: number | null;
  title?: string;
  sku?: string | null;
  quantity?: number;
  price?: string;
}

/** shop must be a bare myshopify.com domain. */
export function normalizeShopDomain(input: string): string {
  const s = input.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(s)) {
    throw new Error('invalid_shop_domain');
  }
  return s;
}

export function shopifyAuthorizeUrl(shop: string, clientId: string, redirectUri: string, state: string): string {
  const p = new URLSearchParams({
    client_id: clientId,
    scope: SHOPIFY_SCOPES.join(','),
    redirect_uri: redirectUri,
    state,
  });
  return `https://${shop}/admin/oauth/authorize?${p.toString()}`;
}

export function adminApiBase(shop: string): string {
  return `https://${shop}/admin/api/${SHOPIFY_API_VERSION}`;
}

/**
 * Shopify signs the OAuth callback query with HMAC-SHA256 (hex) over the
 * query params sorted by key, `key=value` joined with `&`, excluding `hmac`.
 */
export function buildOAuthHmacMessage(params: Record<string, string>): string {
  return Object.keys(params)
    .filter((k) => k !== 'hmac' && k !== 'signature')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
}

/**
 * OAuth `state`: base64url(workspace_id|issued_at_ms|nonce) + '.' + hex HMAC
 * with the app's client secret. Stateless: the callback (a browser redirect
 * with no user JWT) verifies the signature and freshness instead.
 */
export async function signState(workspaceId: string, secret: string, now = Date.now(), nonce = crypto.randomUUID()): Promise<string> {
  const payload = `${workspaceId}|${now}|${nonce}`;
  const b64 = btoa(payload).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const mac = await hmacSha256Hex(secret, b64);
  return `${b64}.${mac}`;
}

export async function verifyState(
  state: string,
  secret: string,
  maxAgeMs = 15 * 60 * 1000,
  now = Date.now(),
): Promise<{ workspaceId: string } | null> {
  const dot = state.lastIndexOf('.');
  if (dot <= 0) return null;
  const b64 = state.slice(0, dot);
  const mac = state.slice(dot + 1);
  const expected = await hmacSha256Hex(secret, b64);
  if (!timingSafeEqualHex(mac, expected)) return null;
  let payload: string;
  try {
    payload = atob(b64.replace(/-/g, '+').replace(/_/g, '/'));
  } catch {
    return null;
  }
  const [workspaceId, ts] = payload.split('|');
  const issued = Number(ts);
  if (!workspaceId || !Number.isFinite(issued) || now - issued > maxAgeMs) return null;
  return { workspaceId };
}

export interface UtmParams {
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  utm_term: string | null;
}

/** UTM parameters from the order's landing_site URL (query string). */
export function parseUtms(landingSite: string | null | undefined): UtmParams {
  const empty: UtmParams = { utm_source: null, utm_medium: null, utm_campaign: null, utm_content: null, utm_term: null };
  if (!landingSite) return empty;
  const q = landingSite.indexOf('?');
  if (q < 0) return empty;
  const p = new URLSearchParams(landingSite.slice(q + 1));
  return {
    utm_source: p.get('utm_source'),
    utm_medium: p.get('utm_medium'),
    utm_campaign: p.get('utm_campaign'),
    utm_content: p.get('utm_content'),
    utm_term: p.get('utm_term'),
  };
}

export interface OrderRow {
  shopify_order_id: string;
  order_number: string | null;
  ordered_at: string;
  cancelled_at: string | null;
  financial_status: string | null;
  currency: string | null;
  total_price: number;
  subtotal_price: number | null;
  test: boolean;
  landing_site: string | null;
  referring_site: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  utm_term: string | null;
}

/** Map a Shopify order to our row shape. One row per order, upserted: an order is never counted twice. */
export function mapOrder(o: ShopifyOrder): OrderRow {
  const utm = parseUtms(o.landing_site);
  return {
    shopify_order_id: String(o.id),
    order_number: o.name ?? (o.order_number != null ? String(o.order_number) : null),
    ordered_at: o.created_at,
    cancelled_at: o.cancelled_at ?? null,
    financial_status: o.financial_status ?? null,
    currency: o.currency ?? null,
    total_price: Number(o.total_price ?? 0),
    subtotal_price: o.subtotal_price != null ? Number(o.subtotal_price) : null,
    test: o.test === true,
    landing_site: o.landing_site ?? null,
    referring_site: o.referring_site ?? null,
    ...utm,
  };
}

export function mapLineItems(o: ShopifyOrder): Record<string, unknown>[] {
  return (o.line_items ?? []).map((li) => ({
    shopify_line_item_id: String(li.id),
    shopify_order_id: String(o.id),
    product_id: li.product_id != null ? String(li.product_id) : null,
    variant_id: li.variant_id != null ? String(li.variant_id) : null,
    title: li.title ?? null,
    sku: li.sku ?? null,
    quantity: li.quantity ?? 0,
    price: li.price != null ? Number(li.price) : null,
  }));
}

/**
 * Last-click attribution guess: utm_content carries the Meta ad id and
 * utm_campaign the Meta campaign id when the ad's URL tags follow Lumen's
 * DEFAULT_URL_TAGS convention. Returns the ids to store (null when unknown).
 */
export function matchAttribution(
  utm: UtmParams,
  knownCampaignIds: ReadonlySet<string>,
  knownAdIds: ReadonlySet<string>,
): { attributed_meta_campaign_id: string | null; attributed_meta_ad_id: string | null } {
  const ad = utm.utm_content && knownAdIds.has(utm.utm_content) ? utm.utm_content : null;
  const camp = utm.utm_campaign && knownCampaignIds.has(utm.utm_campaign) ? utm.utm_campaign : null;
  return { attributed_meta_campaign_id: camp, attributed_meta_ad_id: ad };
}

// ------------------------------------------------------------ crypto ----

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Webhook HMAC: base64 HMAC-SHA256 over the raw request body. */
export async function hmacSha256Base64(secret: string, body: ArrayBuffer): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), body);
  let bin = '';
  for (const b of new Uint8Array(sig)) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------------------------------------------------------- pagination ----

/** Parse the RFC 5988 Link header Shopify uses for cursor pagination. */
export function nextPageInfo(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(',')) {
    const m = part.match(/<([^>]+)>\s*;\s*rel="next"/);
    if (m) {
      try {
        return new URL(m[1]).searchParams.get('page_info');
      } catch {
        return null;
      }
    }
  }
  return null;
}
