-- Phase 5: AI chat. Threads and messages per workspace; an assistant message
-- may carry a proposed action (pause / activate / budget change) that only
-- executes after a user approves it in the UI (via the existing meta-apply
-- Edge Function, which re-checks editor role, plan and guard rails).

create table public.chat_threads (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  created_by   uuid references auth.users (id) on delete set null,
  title        text not null default '',
  created_at   timestamptz not null default now()
);
create index chat_threads_ws_idx on public.chat_threads (workspace_id, created_at desc);

create table public.chat_messages (
  id            bigint generated always as identity primary key,
  thread_id     uuid not null references public.chat_threads (id) on delete cascade,
  role          text not null check (role in ('user', 'assistant')),
  content       text not null default '',
  -- Proposed Meta actions (ApplyAction[] from _shared/meta-apply.ts) + the
  -- model's one-line summary; null on ordinary messages.
  action        jsonb,
  action_status text check (action_status in ('pending', 'applied', 'rejected')),
  created_at    timestamptz not null default now()
);
create index chat_messages_thread_idx on public.chat_messages (thread_id, id);

alter table public.chat_threads enable row level security;
alter table public.chat_messages enable row level security;

create policy chat_threads_read on public.chat_threads for select to authenticated
  using (public.is_workspace_member(workspace_id) or public.is_platform_admin());
create policy chat_threads_insert on public.chat_threads for insert to authenticated
  with check (public.is_workspace_member(workspace_id) and public.workspace_is_active(workspace_id));

create policy chat_messages_read on public.chat_messages for select to authenticated
  using (exists (
    select 1 from public.chat_threads ct
     where ct.id = thread_id
       and (public.is_workspace_member(ct.workspace_id) or public.is_platform_admin())));
create policy chat_messages_insert on public.chat_messages for insert to authenticated
  with check (exists (
    select 1 from public.chat_threads ct
     where ct.id = thread_id
       and public.is_workspace_member(ct.workspace_id)
       and public.workspace_is_active(ct.workspace_id)));
-- Editors mark a proposed action applied/rejected after the UI runs it.
create policy chat_messages_update on public.chat_messages for update to authenticated
  using (exists (
    select 1 from public.chat_threads ct
     where ct.id = thread_id
       and public.is_workspace_editor(ct.workspace_id)))
  with check (exists (
    select 1 from public.chat_threads ct
     where ct.id = thread_id
       and public.is_workspace_editor(ct.workspace_id)));

-- -------------------------------------------------- plan feature: ai_chat ----

update public.plans set features = array_append(features, 'ai_chat')
 where tier in ('growth', 'agency') and not ('ai_chat' = any(features));
