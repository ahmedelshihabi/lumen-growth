-- Lumen Growth: TikTok as a second ads channel.
-- Strategy: reuse the existing ad_accounts / campaigns / ads / insights_daily
-- tables with a `channel` column ('meta' stays the default, so existing rows
-- and the Meta pipeline are untouched). Platform ids live in the existing
-- meta_*_id columns (they are just text external ids); uniqueness becomes
-- (workspace, channel, id) so a Meta and a TikTok id can never collide.

-- ------------------------------------------------------- channel column ----

alter table public.ad_accounts add column channel text not null default 'meta';
alter table public.campaigns   add column channel text not null default 'meta';
alter table public.ads         add column channel text not null default 'meta';
alter table public.insights_daily add column channel text not null default 'meta';

alter table public.ad_accounts add constraint ad_accounts_channel_check check (channel in ('meta', 'tiktok'));
alter table public.campaigns   add constraint campaigns_channel_check check (channel in ('meta', 'tiktok'));
alter table public.ads         add constraint ads_channel_check check (channel in ('meta', 'tiktok'));
alter table public.insights_daily add constraint insights_daily_channel_check check (channel in ('meta', 'tiktok'));

-- Re-key uniqueness to (workspace, channel, external id).
alter table public.ad_accounts drop constraint ad_accounts_workspace_id_meta_account_id_key;
alter table public.ad_accounts add constraint ad_accounts_workspace_channel_account_key unique (workspace_id, channel, meta_account_id);

alter table public.campaigns drop constraint campaigns_pkey;
alter table public.campaigns add constraint campaigns_pkey primary key (workspace_id, channel, meta_campaign_id);

alter table public.ads drop constraint ads_pkey;
alter table public.ads add constraint ads_pkey primary key (workspace_id, channel, meta_ad_id);

alter table public.insights_daily drop constraint insights_daily_workspace_id_level_campaign_id_ad_id_date_key;
alter table public.insights_daily add constraint insights_daily_ws_channel_level_ids_date_key unique (workspace_id, channel, level, campaign_id, ad_id, date);

-- --------------------------------------------------- tiktok_connections ----
-- Holds the TikTok for Business access + refresh tokens. NEVER readable by
-- the client: RLS enabled with no policies AND all privileges revoked from
-- anon/authenticated. Only Edge Functions (service role) read it.

create table public.tiktok_connections (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null unique references public.workspaces (id) on delete cascade,
  open_id           text not null,            -- TikTok user id
  display_name      text,
  access_token      text not null,
  refresh_token     text,
  expires_at        timestamptz,
  refresh_expires_at timestamptz,
  scopes            text[] not null default '{}',
  connected_by      uuid references auth.users (id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
alter table public.tiktok_connections enable row level security;
revoke all on public.tiktok_connections from anon, authenticated;

-- Safe, token-free status for the UI.
create or replace function public.get_tiktok_connection(ws uuid)
returns table (display_name text, expires_at timestamptz, scopes text[], created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select c.display_name, c.expires_at, c.scopes, c.created_at
    from public.tiktok_connections c
   where c.workspace_id = ws
     and (public.is_workspace_member(ws) or public.is_platform_admin());
$$;
revoke execute on function public.get_tiktok_connection(uuid) from public, anon;
grant execute on function public.get_tiktok_connection(uuid) to authenticated;

-- -------------------------------------------------- plan feature: tiktok ----
-- Connecting TikTok is a Growth-and-up feature (same tier as Shopify).

update public.plans set features = array_append(features, 'tiktok')
 where tier in ('growth', 'agency') and not ('tiktok' = any(features));

-- ---------------------------------------------- budget ids: channel prefix ----
-- Budgets store the front-end Dataset campaign id, now qualified by channel
-- ("meta:<external_id>", "tiktok:<external_id>"). Existing rows are Meta.

update public.campaign_budgets
   set campaign_id = 'meta:' || campaign_id
 where campaign_id not like 'meta:%';
