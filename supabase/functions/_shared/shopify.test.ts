import { describe, expect, it } from 'vitest';
import {
  buildOAuthHmacMessage,
  mapLineItems,
  mapOrder,
  matchAttribution,
  nextPageInfo,
  normalizeShopDomain,
  parseUtms,
  signState,
  verifyState,
} from './shopify.ts';

describe('normalizeShopDomain', () => {
  it('accepts a bare myshopify.com domain', () => {
    expect(normalizeShopDomain('brand.myshopify.com')).toBe('brand.myshopify.com');
  });
  it('strips protocol, path and case', () => {
    expect(normalizeShopDomain('https://Brand.myshopify.com/admin')).toBe('brand.myshopify.com');
  });
  it('rejects custom domains and junk', () => {
    expect(() => normalizeShopDomain('brand.com')).toThrow('invalid_shop_domain');
    expect(() => normalizeShopDomain('evil.myshopify.com.eo.cc')).toThrow('invalid_shop_domain');
    expect(() => normalizeShopDomain('')).toThrow('invalid_shop_domain');
  });
});

describe('buildOAuthHmacMessage', () => {
  it('sorts params and drops hmac/signature', () => {
    expect(buildOAuthHmacMessage({ code: 'c', shop: 's', hmac: 'x', state: 't', timestamp: '1' })).toBe('code=c&shop=s&state=t&timestamp=1');
  });
});

describe('state sign/verify', () => {
  it('round-trips a workspace id', async () => {
    const s = await signState('ws-1', 'secret', 1000, 'nonce');
    expect(await verifyState(s, 'secret', 1000, 1001)).toEqual({ workspaceId: 'ws-1' });
  });
  it('rejects a wrong secret and an expired state', async () => {
    const s = await signState('ws-1', 'secret', 1000, 'nonce');
    expect(await verifyState(s, 'other', 1000, 1001)).toBeNull();
    expect(await verifyState(s, 'secret', 10, 5000)).toBeNull();
  });
  it('rejects a tampered payload', async () => {
    const s = await signState('ws-1', 'secret', 1000, 'nonce');
    const tampered = `${btoa('ws-2|1000|nonce')}.${s.split('.')[1]}`;
    expect(await verifyState(tampered, 'secret', 1000, 1001)).toBeNull();
  });
});

describe('parseUtms', () => {
  it('reads utm params from the landing_site query string', () => {
    expect(parseUtms('/products/watch?utm_source=facebook&utm_medium=paid&utm_campaign=123&utm_content=456')).toEqual({
      utm_source: 'facebook',
      utm_medium: 'paid',
      utm_campaign: '123',
      utm_content: '456',
      utm_term: null,
    });
  });
  it('handles missing query and null', () => {
    expect(parseUtms('/products/watch').utm_campaign).toBeNull();
    expect(parseUtms(null).utm_source).toBeNull();
  });
});

describe('mapOrder / mapLineItems', () => {
  const order = {
    id: 5551,
    name: '#1001',
    created_at: '2026-12-01T10:00:00Z',
    financial_status: 'paid',
    currency: 'EGP',
    total_price: '1499.00',
    subtotal_price: '1400.00',
    landing_site: '/p?utm_campaign=123&utm_content=456',
    line_items: [{ id: 99, product_id: 7, title: 'Watch', quantity: 2, price: '700.00' }],
  };
  it('maps one row per order', () => {
    const row = mapOrder(order);
    expect(row.shopify_order_id).toBe('5551');
    expect(row.total_price).toBe(1499);
    expect(row.cancelled_at).toBeNull();
    expect(row.test).toBe(false);
    expect(row.utm_campaign).toBe('123');
  });
  it('maps line items with the parent order id', () => {
    const items = mapLineItems(order);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ shopify_order_id: '5551', product_id: '7', quantity: 2, price: 700 });
  });
});

describe('matchAttribution', () => {
  it('matches only known ids', () => {
    const utm = { utm_source: null, utm_medium: null, utm_campaign: '123', utm_content: '456', utm_term: null };
    expect(matchAttribution(utm, new Set(['123']), new Set(['456']))).toEqual({
      attributed_meta_campaign_id: '123',
      attributed_meta_ad_id: '456',
    });
    expect(matchAttribution(utm, new Set(), new Set(['456'])).attributed_meta_campaign_id).toBeNull();
  });
});

describe('nextPageInfo', () => {
  it('extracts the next page_info cursor', () => {
    const link = '<https://brand.myshopify.com/admin/api/2026-10/orders.json?page_info=abc123>; rel="next"';
    expect(nextPageInfo(link)).toBe('abc123');
  });
  it('returns null without a next link', () => {
    expect(nextPageInfo('<https://x/orders.json?page_info=zzz>; rel="previous"')).toBeNull();
    expect(nextPageInfo(null)).toBeNull();
  });
});
