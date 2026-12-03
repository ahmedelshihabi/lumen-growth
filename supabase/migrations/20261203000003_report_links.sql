-- Phase 4: client reports. View-only share links (and print-to-PDF from the
-- shared page) so an agency can send a client a live read-only report without
-- inviting them as a workspace member.

create table public.report_links (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  token        text not null unique default encode(gen_random_bytes(24), 'hex'),
  label        text not null default '',
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz,
  revoked_at   timestamptz
);
create index report_links_ws_idx on public.report_links (workspace_id, created_at desc);

alter table public.report_links enable row level security;

create policy report_links_read on public.report_links for select to authenticated
  using (public.is_workspace_member(workspace_id) or public.is_platform_admin());
create policy report_links_insert on public.report_links for insert to authenticated
  with check (public.is_workspace_editor(workspace_id) and public.workspace_is_active(workspace_id));
-- Editors can revoke (set revoked_at) and relabel; rows are never deleted so a
-- client with an old link gets a clear "revoked" page instead of a 404.
create policy report_links_update on public.report_links for update to authenticated
  using (public.is_workspace_editor(workspace_id))
  with check (public.is_workspace_editor(workspace_id));

-- ------------------------------------------------- plan feature: reports ----

update public.plans set features = array_append(features, 'client_reports')
 where tier in ('growth', 'agency') and not ('client_reports' = any(features));
