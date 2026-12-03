-- Lumen Growth: Shopify connections, orders, line items, store-ROAS read RPC.
-- Multi-tenant: every merchant connects their own shop via OAuth; orders are
-- stored once per (workspace, shop, order id) and upserted, never duplicated.

-- ------------------------------------------------- shopify_connections ----
-- Holds the shop's offline access token. NEVER readable by the client:
-- RLS enabled with no policies AND all privileges revoked from
-- anon/authenticated. Only Edge Functions (service role) read it.

create table public.shopify_connections (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references public.workspaces (id) on delete cascade,
  shop_domain     text not null,              -- brand.myshopify.com
  access_token    text not null,
  scopes          text[] not null default '{}',
  installed_by    uuid references auth.users (id) on delete set null,
  uninstalled_at  timestamptz,                -- set by the app/uninstalled webhook
  backfill_done   boolean not null default false,
  last_synced_at  timestamptz,
  last_sync_error text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (workspace_id, shop_domain)
);
alter table public.shopify_connections enable row level security;
revoke all on public.shopify_connections from anon, authenticated;

-- Safe, token-free status list for the UI.
create or replace function public.get_shopify_connections(ws uuid)
returns table (shop_domain text, active boolean, backfill_done boolean, last_synced_at timestamptz, last_sync_error text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select c.shop_domain, c.uninstalled_at is null, c.backfill_done, c.last_synced_at, c.last_sync_error, c.created_at
    from public.shopify_connections c
   where c.workspace_id = ws
     and (public.is_workspace_member(ws) or public.is_platform_admin())
   order by c.created_at;
$$;
revoke execute on function public.get_shopify_connections(uuid) from public, anon;
grant execute on function public.get_shopify_connections(uuid) to authenticated;

-- ------------------------------------------------------- shopify_orders ----

create table public.shopify_orders (
  id              bigint generated always as identity primary key,
  workspace_id    uuid not null references public.workspaces (id) on delete cascade,
  shop_domain     text not null,
  shopify_order_id text not null,
  order_number    text,
  ordered_at      timestamptz not null,
  cancelled_at    timestamptz,
  financial_status text,
  currency        text,
  total_price     numeric(14, 2) not null default 0,
  subtotal_price  numeric(14, 2),
  test            boolean not null default false,
  landing_site    text,
  referring_site  text,
  utm_source      text,
  utm_medium      text,
  utm_campaign    text,
  utm_content     text,
  utm_term        text,
  attributed_meta_campaign_id text,
  attributed_meta_ad_id       text,
  synced_at       timestamptz not null default now(),
  unique (workspace_id, shop_domain, shopify_order_id)
);
create index shopify_orders_ws_date_idx on public.shopify_orders (workspace_id, ordered_at);
create index shopify_orders_attr_ad_idx on public.shopify_orders (workspace_id, attributed_meta_ad_id) where attributed_meta_ad_id is not null;

-- --------------------------------------------------- shopify_line_items ----

create table public.shopify_line_items (
  id              bigint generated always as identity primary key,
  workspace_id    uuid not null references public.workspaces (id) on delete cascade,
  shop_domain     text not null,
  shopify_order_id text not null,
  shopify_line_item_id text not null,
  product_id      text,
  variant_id      text,
  title           text,
  sku             text,
  quantity        integer not null default 0,
  price           numeric(14, 2),
  unique (workspace_id, shop_domain, shopify_order_id, shopify_line_item_id)
);
create index shopify_line_items_ws_product_idx on public.shopify_line_items (workspace_id, product_id);

-- ------------------------------------------------------------------ RLS ----

alter table public.shopify_orders enable row level security;
alter table public.shopify_line_items enable row level security;

create policy shopify_orders_read on public.shopify_orders for select to authenticated
  using (public.is_workspace_member(workspace_id) or public.is_platform_admin());
create policy shopify_line_items_read on public.shopify_line_items for select to authenticated
  using (public.is_workspace_member(workspace_id) or public.is_platform_admin());

revoke all on public.shopify_orders, public.shopify_line_items from anon;
revoke insert, update, delete on public.shopify_orders, public.shopify_line_items from authenticated;

-- ------------------------------------------------- store sales read RPC ----
-- Daily store revenue + order counts for the Store ROAS tiles. Excludes
-- cancelled and test orders. Revenue is in the shop's own currency per row;
-- one shop usually means one currency, mixed shops are summed per currency.

create or replace function public.get_shopify_daily_sales(ws uuid, since date, until date)
returns table (date date, shop_domain text, currency text, revenue numeric, orders bigint)
language sql stable security definer set search_path = '' as $$
  select o.ordered_at::date, o.shop_domain, coalesce(o.currency, ''), sum(o.total_price), count(*)
    from public.shopify_orders o
   where o.workspace_id = ws
     and o.ordered_at::date between since and until
     and o.cancelled_at is null
     and not o.test
     and (public.is_workspace_member(ws) or public.is_platform_admin())
   group by 1, 2, 3
   order by 1;
$$;
revoke execute on function public.get_shopify_daily_sales(uuid, date, date) from public, anon;
grant execute on function public.get_shopify_daily_sales(uuid, date, date) to authenticated;

-- ------------------------------------------------- plan feature: shopify ----
-- Shopify connection + store ROAS is a Growth-and-up feature.

update public.plans set features = array_append(features, 'shopify')
 where tier in ('growth', 'agency') and not ('shopify' = any(features));
