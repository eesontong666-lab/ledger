-- ---------- 自己加的账户类型（例如「旅行基金」「电子钱包」），账户页按类型分组 ----------
create table if not exists public.account_groups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  icon text not null default '🗂️',
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);
alter table public.account_groups enable row level security;
drop policy if exists "account_groups_all_own" on public.account_groups;
create policy "account_groups_all_own" on public.account_groups
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
alter table public.assets
  add column if not exists group_id uuid references public.account_groups(id) on delete set null;

grant select, insert, update, delete on public.account_groups to authenticated;
grant all on public.account_groups to service_role;
