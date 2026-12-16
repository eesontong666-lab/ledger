-- 一次建好整个数据库。可以重复执行（每次部署都会跑一遍），已经有的东西不会被动到。
-- 由 scripts/setup-db.mjs 在 Vercel 构建时执行；也可以整段贴进 Supabase 的 SQL Editor 手动跑。

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- ---------- 枚举 ----------
do $$ begin
  create type public.category_type as enum ('income', 'expense');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.asset_category as enum ('cash', 'savings', 'investment', 'property', 'other_asset');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.liability_category as enum ('loan', 'credit_card', 'mortgage', 'other_liability');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.spending_style as enum ('daily_life', 'online_shopping', 'travel', 'dining', 'mixed');
exception when duplicate_object then null; end $$;

-- ---------- 表 ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  created_at timestamptz not null default now()
);

create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  type public.category_type not null,
  label_zh text not null,
  icon text,
  sort_order int not null default 0
);

create table if not exists public.assets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  category public.asset_category not null,
  balance numeric(14,2) not null default 0,
  income_split_percent numeric(5,2) not null default 0
    check (income_split_percent >= 0 and income_split_percent <= 100),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.liabilities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  category public.liability_category not null,
  balance numeric(14,2) not null default 0,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.liability_entries (
  id uuid primary key default gen_random_uuid(),
  liability_id uuid not null references public.liabilities(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  amount numeric(14,2) not null,
  note text,
  occurred_on date not null default current_date,
  created_at timestamptz not null default now()
);

create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  category_id uuid not null references public.categories(id),
  type public.category_type not null,
  amount numeric(14,2) not null check (amount > 0),
  occurred_on date not null default current_date,
  note text,
  merchant text,
  asset_id uuid references public.assets(id) on delete set null,
  source text not null default 'manual',
  raw_text text,
  original_amount numeric(20,8),
  original_currency text,
  needs_review boolean not null default false,
  needs_account boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.budgets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  category_id uuid not null references public.categories(id),
  month date not null,
  limit_amount numeric(14,2) not null check (limit_amount >= 0),
  created_at timestamptz not null default now(),
  unique (user_id, category_id, month)
);

create table if not exists public.savings_goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  target_amount numeric(14,2) not null check (target_amount > 0),
  target_date date,
  current_amount numeric(14,2) not null default 0,
  asset_id uuid references public.assets(id) on delete set null,
  created_at timestamptz not null default now(),
  archived boolean not null default false
);

create table if not exists public.goal_contributions (
  id uuid primary key default gen_random_uuid(),
  goal_id uuid not null references public.savings_goals(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  amount numeric(14,2) not null,
  occurred_on date not null default current_date,
  note text,
  created_at timestamptz not null default now()
);

create table if not exists public.financial_profile (
  user_id uuid primary key references auth.users(id) on delete cascade,
  monthly_income numeric(14,2) not null default 0,
  monthly_expense_override numeric(14,2),
  existing_monthly_debt numeric(14,2) not null default 0,
  target_car_price numeric(14,2),
  spending_style public.spending_style,
  updated_at timestamptz not null default now()
);

-- 截图记账的密钥：只存 sha256(token)
create table if not exists public.capture_tokens (
  user_id uuid primary key references auth.users(id) on delete cascade,
  token_hash text not null unique,
  default_asset_id uuid references public.assets(id) on delete set null,
  ask_account boolean not null default true,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

-- 进入 App 的 6 位密码（整张表只有一行；没有任何 policy，只有下面的函数和 service role 能碰）
create table if not exists public.app_passcode (
  id boolean primary key default true check (id),
  owner_id uuid not null references auth.users(id) on delete cascade,
  passcode_hash text,
  failed_attempts int not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

-- ---------- 旧版本升级时补上后来才加的栏位（全新安装时这些已经在上面建好，不会重复） ----------
alter table public.transactions
  add column if not exists original_amount numeric(20,8),
  add column if not exists original_currency text,
  add column if not exists needs_review boolean not null default false,
  add column if not exists needs_account boolean not null default false;
alter table public.capture_tokens
  add column if not exists income_asset_id uuid references public.assets(id) on delete set null;

-- ask_account 是后来才加的。升级时，原本已经选好固定账户的人保持原样，不要突然开始问。
do $$ begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'capture_tokens' and column_name = 'ask_account') then
    alter table public.capture_tokens add column ask_account boolean not null default true;
    update public.capture_tokens set ask_account = false where default_asset_id is not null;
  end if;
end $$;

-- ---------- 索引 ----------
create index if not exists transactions_user_date_idx on public.transactions (user_id, occurred_on desc);
create index if not exists transactions_user_category_idx on public.transactions (user_id, category_id);
create index if not exists transactions_category_id_idx on public.transactions (category_id);
create index if not exists transactions_asset_idx on public.transactions (asset_id);
create unique index if not exists categories_type_label_key on public.categories (type, label_zh);
create index if not exists transactions_needs_account_idx on public.transactions (user_id) where needs_account;
create index if not exists transactions_needs_review_idx on public.transactions (user_id) where needs_review;
create index if not exists assets_user_id_idx on public.assets (user_id);
create index if not exists liabilities_user_id_idx on public.liabilities (user_id);
create index if not exists liability_entries_liability_idx on public.liability_entries (liability_id, occurred_on desc);
create index if not exists liability_entries_user_idx on public.liability_entries (user_id);
create index if not exists savings_goals_user_id_idx on public.savings_goals (user_id);
create index if not exists savings_goals_asset_idx on public.savings_goals (asset_id);
create index if not exists goal_contributions_goal_id_idx on public.goal_contributions (goal_id);
create index if not exists goal_contributions_user_id_idx on public.goal_contributions (user_id);
create index if not exists budgets_category_id_idx on public.budgets (category_id);

-- ---------- 行级权限：每个人只能看到、改动自己的资料 ----------
alter table public.profiles enable row level security;
alter table public.categories enable row level security;
alter table public.assets enable row level security;
alter table public.liabilities enable row level security;
alter table public.liability_entries enable row level security;
alter table public.transactions enable row level security;
alter table public.budgets enable row level security;
alter table public.savings_goals enable row level security;
alter table public.goal_contributions enable row level security;
alter table public.financial_profile enable row level security;
alter table public.capture_tokens enable row level security;
alter table public.app_passcode enable row level security;

drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own" on public.profiles for select using ((select auth.uid()) = id);
drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles for update using ((select auth.uid()) = id);

drop policy if exists "categories_select_all" on public.categories;
create policy "categories_select_all" on public.categories for select using (true);

-- 分类是整个账本共用的：谁都能读，登录的主人可以自己新增 / 修改 / 删除
drop policy if exists "categories_insert_auth" on public.categories;
create policy "categories_insert_auth" on public.categories for insert to authenticated with check (true);
drop policy if exists "categories_update_auth" on public.categories;
create policy "categories_update_auth" on public.categories for update to authenticated using (true) with check (true);
drop policy if exists "categories_delete_auth" on public.categories;
create policy "categories_delete_auth" on public.categories for delete to authenticated using (true);

drop policy if exists "transactions_select_own" on public.transactions;
create policy "transactions_select_own" on public.transactions for select using ((select auth.uid()) = user_id);
drop policy if exists "transactions_insert_own" on public.transactions;
create policy "transactions_insert_own" on public.transactions for insert with check ((select auth.uid()) = user_id);
drop policy if exists "transactions_update_own" on public.transactions;
create policy "transactions_update_own" on public.transactions
  for update using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "transactions_delete_own" on public.transactions;
create policy "transactions_delete_own" on public.transactions for delete using ((select auth.uid()) = user_id);

drop policy if exists "budgets_select_own" on public.budgets;
create policy "budgets_select_own" on public.budgets for select using ((select auth.uid()) = user_id);
drop policy if exists "budgets_insert_own" on public.budgets;
create policy "budgets_insert_own" on public.budgets for insert with check ((select auth.uid()) = user_id);
drop policy if exists "budgets_update_own" on public.budgets;
create policy "budgets_update_own" on public.budgets
  for update using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "budgets_delete_own" on public.budgets;
create policy "budgets_delete_own" on public.budgets for delete using ((select auth.uid()) = user_id);

drop policy if exists "assets_all_own" on public.assets;
create policy "assets_all_own" on public.assets
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "liabilities_all_own" on public.liabilities;
create policy "liabilities_all_own" on public.liabilities
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "liability_entries_all_own" on public.liability_entries;
create policy "liability_entries_all_own" on public.liability_entries
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "goals_all_own" on public.savings_goals;
create policy "goals_all_own" on public.savings_goals
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "goal_contributions_all_own" on public.goal_contributions;
create policy "goal_contributions_all_own" on public.goal_contributions
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "financial_profile_all_own" on public.financial_profile;
create policy "financial_profile_all_own" on public.financial_profile
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "capture_tokens_all_own" on public.capture_tokens;
create policy "capture_tokens_all_own" on public.capture_tokens
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- ---------- 函数和触发器 ----------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'display_name', new.email))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.apply_goal_contribution()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if TG_OP = 'INSERT' then
    update public.savings_goals set current_amount = current_amount + new.amount where id = new.goal_id;
  elsif TG_OP = 'DELETE' then
    update public.savings_goals set current_amount = current_amount - old.amount where id = old.goal_id;
  elsif TG_OP = 'UPDATE' then
    update public.savings_goals set current_amount = current_amount - old.amount + new.amount where id = new.goal_id;
  end if;
  return null;
end;
$$;

drop trigger if exists goal_contributions_sync on public.goal_contributions;
create trigger goal_contributions_sync
  after insert or update or delete on public.goal_contributions
  for each row execute function public.apply_goal_contribution();

-- ---------- 记住用户改过的商家分类 ----------
-- 商家名字的比对键：只留字母数字、全部大写（"McDonald's SS15" → "MCDONALDSSS15"）
create or replace function public.merchant_key(p_merchant text)
returns text
language sql
immutable
set search_path = public
as $$
  select upper(regexp_replace(coalesce(p_merchant, ''), '[^[:alnum:]]+', '', 'g'));
$$;

create table if not exists public.merchant_rules (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  merchant_key text not null,
  merchant_name text not null,
  category_id uuid not null references public.categories(id) on delete cascade,
  updated_at timestamptz not null default now(),
  primary key (user_id, merchant_key)
);
create index if not exists merchant_rules_category_idx on public.merchant_rules (category_id);
alter table public.merchant_rules enable row level security;
drop policy if exists "merchant_rules_all_own" on public.merchant_rules;
create policy "merchant_rules_all_own" on public.merchant_rules
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- 用户在 App 里改了某笔交易的分类时调用：记住这个商家，同一商家的其他记录（包括“待分类”的）一起改。返回改了几笔。
create or replace function public.remember_merchant_category(p_merchant text, p_category_id uuid)
returns int
language plpgsql
security invoker set search_path = public
as $$
declare
  v_key text := public.merchant_key(p_merchant);
  v_type public.category_type;
  v_count int;
begin
  if v_key = '' or (select auth.uid()) is null then
    return 0;
  end if;
  select type into v_type from public.categories where id = p_category_id;
  if v_type is null then
    return 0;
  end if;

  insert into public.merchant_rules (user_id, merchant_key, merchant_name, category_id)
  values ((select auth.uid()), v_key, trim(p_merchant), p_category_id)
  on conflict (user_id, merchant_key)
  do update set category_id = excluded.category_id, merchant_name = excluded.merchant_name, updated_at = now();

  update public.transactions
    set category_id = p_category_id, needs_review = false
    where user_id = (select auth.uid())
      and type = v_type
      and (category_id <> p_category_id or needs_review)
      and public.merchant_key(merchant) = v_key;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.remember_merchant_category(text, uuid) from public, anon;
grant execute on function public.remember_merchant_category(text, uuid) to authenticated;

-- 快捷指令没有登录 cookie，靠密钥识别用户。security definer 才能越过 RLS 写入该用户的交易。
-- 旧版本（参数比较少）要先删掉，否则会和新版并存、调用时分不清
drop function if exists public.capture_transaction(text, numeric, text, text, date, text);
drop function if exists public.capture_transaction(text, numeric, text, text, date, text, numeric, text);
drop function if exists public.capture_transaction(text, numeric, text, text, date, text, numeric, text, boolean);

-- 截图上有没有出现你自己账户的名字（跟你在 App 里打的名字一样，大小写、换行不计较）。
-- 只出现一个就用它；出现好几个（例如转账画面上 From 和 To 都是你的账户），
-- 支出看 From 后面那个，进账看 To 后面那个。认不出来返回 null。
create or replace function public._account_from_text(p_user uuid, p_raw_text text, p_type text default 'expense')
returns uuid
language plpgsql
stable
security definer set search_path = public
as $$
declare
  -- Ryt 的 “Ryt Pocket” 就是主户口，当成 “Main Account”
  v_text text := replace(' ' || regexp_replace(lower(coalesce(p_raw_text, '')), '\s+', ' ', 'g') || ' ', 'ryt pocket', 'main account');
  v_ids uuid[];
  v_keep uuid[];
  v_dir text := case when p_type = 'income' then '[^a-z0-9](to|into|kepada|ke|至|转入)' else '[^a-z0-9](from|pay from|debit from|daripada|dari|从|转出)' end;
begin
  with a as (
    select id, regexp_replace(lower(trim(name)), '\s+', ' ', 'g') as n
    from public.assets where user_id = p_user
  ), m as (
    select id, n, regexp_replace(n, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g') as rx
    from a
    where length(n) >= 3
      and v_text ~ ('[^a-z0-9]' || regexp_replace(n, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g') || '[^a-z0-9]')
  ), longest as (
    -- 「Savings」和「Long Term Savings」都对上时，只算长的那个
    select * from m where not exists (select 1 from m o where o.id <> m.id and length(o.n) > length(m.n) and position(m.n in o.n) > 0)
  )
  select array_agg(id),
         array_agg(id) filter (where v_text ~ (v_dir || '\W{0,3}' || rx || '[^a-z0-9]'))
    into v_ids, v_keep
  from longest;

  if cardinality(v_ids) = 1 then return v_ids[1]; end if;
  if cardinality(v_keep) = 1 then return v_keep[1]; end if;
  return null;
end;
$$;
revoke all on function public._account_from_text(uuid, text, text) from public, anon, authenticated;

create or replace function public.capture_transaction(
  p_token text,
  p_amount numeric,
  p_merchant text,
  p_category_label text,
  p_occurred_on date,
  p_raw_text text,
  p_original_amount numeric default null,
  p_original_currency text default null,
  p_uncertain boolean default false,
  p_type text default 'expense'
)
returns json
language plpgsql
security definer set search_path = public
as $$
declare
  v_user uuid;
  v_asset uuid;
  v_ask_account boolean;
  v_income_asset uuid;
  v_need_account boolean := false;
  v_accounts int;
  v_named uuid;
  v_type public.category_type := case when p_type = 'income' then 'income' else 'expense' end;
  v_fallback text := case when p_type = 'income' then '其他收入' else '其他支出' end;
  v_category uuid;
  v_learned boolean := false;
  v_review boolean;
  v_label text;
  v_id uuid;
begin
  select user_id, default_asset_id, ask_account, income_asset_id into v_user, v_asset, v_ask_account, v_income_asset
  from public.capture_tokens
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');

  if v_user is null then
    raise exception 'invalid token' using errcode = '28000';
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'invalid amount' using errcode = '22023';
  end if;

  -- 同一张截图（同一个参考编号）之前记过了，就不再记
  if substring(coalesce(p_raw_text, '') from '(?:^|[^0-9A-Z])(\d{6}[0-9A-Z]{9})(?:[^0-9A-Z]|$)') ~ '[A-Z]' then
    select id into v_id from public.transactions
    where user_id = v_user and raw_text like '%' || substring(p_raw_text from '(?:^|[^0-9A-Z])(\d{6}[0-9A-Z]{9})(?:[^0-9A-Z]|$)') || '%'
    limit 1;
    if v_id is not null then
      return json_build_object('id', v_id, 'duplicate', true);
    end if;
  end if;
  -- 不小心敲了好几下：同一天、同金额、同收入/支出，截图上的交易时间（例如 3:32 PM）也一样 → 重复
  if substring(coalesce(p_raw_text, '') from '(\d{1,2}:\d{2}\s*[AaPp][Mm])') is not null then
    select id into v_id from public.transactions
    where user_id = v_user and type = v_type and amount = round(p_amount, 2)
      and occurred_on = coalesce(p_occurred_on, current_date)
      and source = 'screenshot'
      and position(upper(regexp_replace(substring(p_raw_text from '(\d{1,2}:\d{2}\s*[AaPp][Mm])'), '\s+', '', 'g'))
                   in upper(regexp_replace(coalesce(raw_text, ''), '\s+', '', 'g'))) > 0
    limit 1;
    if v_id is not null then
      return json_build_object('id', v_id, 'duplicate', true);
    end if;
  end if;

  -- 用户以前给这个商家 / 这个人选过分类（同一种：支出看支出的，收入看收入的）
  if public.merchant_key(p_merchant) <> '' then
    select r.category_id into v_category
    from public.merchant_rules r
    join public.categories c on c.id = r.category_id and c.type = v_type
    where r.user_id = v_user and r.merchant_key = public.merchant_key(p_merchant);
    v_learned := v_category is not null;
  end if;

  if v_category is null then
    select id into v_category from public.categories
    where type = v_type and label_zh = coalesce(p_category_label, v_fallback)
    limit 1;
  end if;
  if v_category is null then
    select id into v_category from public.categories
    where type = v_type and label_zh = v_fallback limit 1;
  end if;
  select label_zh into v_label from public.categories where id = v_category;

  -- 截图上写着你哪个账户，就用哪个，不问也不管默认账户（选了「不记到账户」的除外）
  v_named := case when v_ask_account or v_asset is not null
                  then public._account_from_text(v_user, p_raw_text, p_type) end;

  if v_named is not null then
    v_asset := v_named;
  elsif v_ask_account then
    v_asset := null;
    select count(*) into v_accounts from public.assets where user_id = v_user;
    if v_accounts = 1 then
      select id into v_asset from public.assets where user_id = v_user;
    elsif v_accounts > 1 then
      v_need_account := true;
    end if;
  end if;

  -- 进账（别人转钱给你、退款…）有自己的默认账户时，直接存进那里，不用问。
  -- 工资除外：工资通常要按比例分进好几个账户，照付款的方式处理。
  if v_named is null and v_type = 'income' and v_income_asset is not null and v_label is distinct from '工资' then
    v_asset := v_income_asset;
    v_need_account := false;
  end if;

  v_review := coalesce(p_uncertain, false) and not v_learned;

  insert into public.transactions
    (user_id, category_id, type, amount, occurred_on, note, merchant, asset_id, source, raw_text,
     original_amount, original_currency, needs_review, needs_account)
  values
    (v_user, v_category, v_type, round(p_amount, 2), coalesce(p_occurred_on, current_date),
     null, nullif(trim(p_merchant), ''), v_asset, 'screenshot', left(p_raw_text, 4000),
     p_original_amount, nullif(upper(trim(p_original_currency)), ''), v_review, v_need_account)
  returning id into v_id;

  -- 支出：账户余额减少；收入：账户余额增加
  if v_asset is not null then
    update public.assets
      set balance = balance + (case when v_type = 'income' then 1 else -1 end) * round(p_amount, 2),
          updated_at = now()
      where id = v_asset;
  end if;

  update public.capture_tokens set last_used_at = now() where user_id = v_user;

  return json_build_object(
    'id', v_id, 'type', v_type, 'category', v_label, 'learned', v_learned, 'needs_review', v_review,
    'needs_account', v_need_account,
    'is_transfer', (select is_transfer from public.transactions where id = v_id),
    'account', (select name from public.assets where id = v_asset),
    'accounts', case when v_need_account then
      (select json_agg(name order by created_at) from public.assets where user_id = v_user) end);
end;
$$;

-- 把一笔交易挂到某个账户上（或换账户），同时把余额调对。内部用，不对外开放。
create or replace function public._move_transaction_account(p_user uuid, p_tx uuid, p_asset uuid)
returns numeric
language plpgsql
security definer set search_path = public
as $$
declare
  t public.transactions%rowtype;
  v_delta numeric;
  v_balance numeric;
begin
  select * into t from public.transactions where id = p_tx and user_id = p_user for update;
  if not found then
    return null;
  end if;
  if p_asset is not null and not exists (select 1 from public.assets where id = p_asset and user_id = p_user) then
    return null;
  end if;

  -- 支出让余额变少，收入让余额变多
  v_delta := case when t.type = 'income' then t.amount else -t.amount end;
  if t.asset_id is not distinct from p_asset then
    update public.transactions set needs_account = false where id = p_tx;
  else
    if t.asset_id is not null then
      update public.assets set balance = balance - v_delta, updated_at = now() where id = t.asset_id;
    end if;
    if p_asset is not null then
      update public.assets set balance = balance + v_delta, updated_at = now() where id = p_asset;
    end if;
    update public.transactions set asset_id = p_asset, needs_account = false where id = p_tx;
  end if;

  select balance into v_balance from public.assets where id = p_asset;
  return v_balance;
end;
$$;
revoke all on function public._move_transaction_account(uuid, uuid, uuid) from public, anon, authenticated;

-- App 里改某笔交易的账户
create or replace function public.set_transaction_account(p_id uuid, p_asset_id uuid)
returns numeric
language sql
security definer set search_path = public
as $$
  select public._move_transaction_account((select auth.uid()), p_id, p_asset_id);
$$;
revoke all on function public.set_transaction_account(uuid, uuid) from public, anon;
grant execute on function public.set_transaction_account(uuid, uuid) to authenticated;

-- 交易的每一栏都可以手动改：金额、商家、日期、备注。
-- 金额改了、而且这笔挂在某个账户上时，账户余额跟着补差额。
create or replace function public.update_transaction_details(
  p_id uuid,
  p_amount numeric,
  p_merchant text,
  p_occurred_on date,
  p_note text
)
returns void
language plpgsql
security definer set search_path = public
as $$
declare
  t public.transactions%rowtype;
  v_amount numeric := round(p_amount, 2);
begin
  select * into t from public.transactions
  where id = p_id and user_id = (select auth.uid()) for update;
  if not found then
    raise exception 'transaction not found' using errcode = '22023';
  end if;
  if v_amount is null or v_amount <= 0 then
    raise exception 'invalid amount' using errcode = '22023';
  end if;

  if t.asset_id is not null and v_amount <> t.amount then
    -- 支出变多 → 余额再少一点；收入变多 → 余额再多一点
    update public.assets
      set balance = balance + (v_amount - t.amount) * (case when t.type = 'income' then 1 else -1 end),
          updated_at = now()
      where id = t.asset_id;
  end if;

  update public.transactions
    set amount = v_amount,
        merchant = nullif(trim(coalesce(p_merchant, '')), ''),
        occurred_on = coalesce(p_occurred_on, t.occurred_on),
        note = nullif(trim(coalesce(p_note, '')), '')
    where id = p_id;
end;
$$;

-- 快捷指令弹出选单后，把用户选的账户写回去。p_ids 可以是一个 id，或用逗号隔开的好几个（列表截图）。
create or replace function public.capture_set_account(p_token text, p_ids text, p_account_name text)
returns json
language plpgsql
security definer set search_path = public
as $$
declare
  v_user uuid;
  v_asset uuid;
  v_name text;
  v_id text;
  v_balance numeric;
  v_count int := 0;
begin
  select user_id into v_user from public.capture_tokens
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  if v_user is null then
    raise exception 'invalid token' using errcode = '28000';
  end if;

  select id, name into v_asset, v_name from public.assets
  where user_id = v_user and lower(trim(name)) = lower(trim(p_account_name))
  order by created_at limit 1;
  if v_asset is null then
    raise exception 'unknown account' using errcode = '22023';
  end if;

  foreach v_id in array string_to_array(coalesce(p_ids, ''), ',') loop
    if trim(v_id) ~ '^[0-9a-fA-F-]{36}$' then
      v_balance := public._move_transaction_account(v_user, trim(v_id)::uuid, v_asset);
      if v_balance is not null then
        v_count := v_count + 1;
      end if;
    end if;
  end loop;

  select balance into v_balance from public.assets where id = v_asset;
  return json_build_object('account', v_name, 'balance', v_balance, 'count', v_count);
end;
$$;
revoke all on function public.capture_set_account(text, text, text) from public;
grant execute on function public.capture_set_account(text, text, text) to anon, authenticated;

-- 一张截图里有好几笔交易（银行的活动列表）：一次全部记下
-- p_items: [{ amount, merchant, category, date, uncertain, nth }]
--   nth = 这一笔是这张截图里“同一天、同金额、同商家”的第几笔（从 1 开始）。
--   账本里已经有 nth 笔或更多一样的，就当作记过了，跳过。这样之前敲过两下的不会重复，
--   同一天真的买了两次一样的也不会被漏掉。
create or replace function public.capture_transactions_bulk(p_token text, p_items jsonb, p_raw_text text)
returns json
language plpgsql
security definer set search_path = public
as $$
declare
  v_user uuid;
  v_item jsonb;
  v_amount numeric;
  v_date date;
  v_merchant text;
  v_type public.category_type;
  v_existing int;
  v_one json;
  v_results jsonb := '[]'::jsonb;
  v_added int := 0;
  v_skipped int := 0;
begin
  select user_id into v_user from public.capture_tokens
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  if v_user is null then
    raise exception 'invalid token' using errcode = '28000';
  end if;

  for v_item in select value from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    v_amount := round((v_item->>'amount')::numeric, 2);
    v_date := coalesce((v_item->>'date')::date, current_date);
    v_merchant := v_item->>'merchant';
    v_type := case when v_item->>'type' = 'income' then 'income' else 'expense' end;
    if v_amount is null or v_amount <= 0 then
      continue;
    end if;

    select count(*) into v_existing from public.transactions
    where user_id = v_user and type = v_type and occurred_on = v_date and amount = v_amount
      and public.merchant_key(merchant) = public.merchant_key(v_merchant);

    if v_existing >= coalesce((v_item->>'nth')::int, 1) then
      v_skipped := v_skipped + 1;
      v_results := v_results || jsonb_build_object('skipped', true);
    else
      v_one := public.capture_transaction(
        p_token, v_amount, v_merchant, v_item->>'category', v_date, p_raw_text,
        null, null, coalesce((v_item->>'uncertain')::boolean, false), v_type::text);
      v_added := v_added + 1;
      v_results := v_results || (v_one::jsonb || jsonb_build_object('skipped', false));
    end if;
  end loop;

  return json_build_object('results', v_results, 'added', v_added, 'skipped', v_skipped);
end;
$$;

-- 快捷指令弹出选单后，把用户选的分类写回去（同样靠密钥识别用户）。
-- p_remember = true 时记住这个商家，以后不再问，同一商家的旧记录也一起改。
create or replace function public.capture_set_category(
  p_token text,
  p_id uuid,
  p_category_label text,
  p_remember boolean default true
)
returns json
language plpgsql
security definer set search_path = public
as $$
declare
  v_user uuid;
  v_type public.category_type;
  v_category uuid;
  v_merchant text;
  v_key text;
begin
  select user_id into v_user from public.capture_tokens
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  if v_user is null then
    raise exception 'invalid token' using errcode = '28000';
  end if;

  select type into v_type from public.transactions where id = p_id and user_id = v_user;
  if v_type is null then
    raise exception 'transaction not found' using errcode = '22023';
  end if;

  select id into v_category from public.categories
  where type = v_type and label_zh = p_category_label limit 1;
  if v_category is null then
    raise exception 'unknown category' using errcode = '22023';
  end if;

  update public.transactions
    set category_id = v_category, needs_review = false
    where id = p_id and user_id = v_user
    returning merchant into v_merchant;

  v_key := public.merchant_key(v_merchant);
  if coalesce(p_remember, true) and v_key <> '' then
    insert into public.merchant_rules (user_id, merchant_key, merchant_name, category_id)
    values (v_user, v_key, trim(v_merchant), v_category)
    on conflict (user_id, merchant_key)
    do update set category_id = excluded.category_id, merchant_name = excluded.merchant_name, updated_at = now();

    update public.transactions
      set category_id = v_category, needs_review = false
      where user_id = v_user and type = v_type and public.merchant_key(merchant) = v_key
        and (category_id <> v_category or needs_review);
  end if;

  return json_build_object('category', p_category_label, 'merchant', v_merchant, 'type', v_type);
end;
$$;

-- 登录页用：密码设了没有（还没有主人时返回 null）
create or replace function public.app_passcode_state()
returns text
language sql
security definer set search_path = public
stable
as $$
  select case when passcode_hash is null then 'unset' else 'set' end from public.app_passcode;
$$;

-- 验证 / 第一次设置密码。只给服务器（service role）调用。连错 5 次锁 15 分钟。
-- 注意：Supabase 的 API 角色不允许没有 WHERE 的 UPDATE，所以都写 where id。
create or replace function public.app_passcode_login(p_passcode text, p_setup boolean)
returns json
language plpgsql
security definer set search_path = public, extensions
as $$
declare
  r public.app_passcode%rowtype;
begin
  select * into r from public.app_passcode for update;
  if not found then
    return json_build_object('status', 'noowner');
  end if;

  if p_passcode is null or p_passcode !~ '^[0-9]{6}$' then
    return json_build_object('status', 'invalid');
  end if;

  if r.locked_until is not null and r.locked_until > now() then
    return json_build_object('status', 'locked',
      'seconds', ceil(extract(epoch from r.locked_until - now()))::int);
  end if;

  if r.passcode_hash is null then
    if not coalesce(p_setup, false) then
      return json_build_object('status', 'unset');
    end if;
    update public.app_passcode
      set passcode_hash = crypt(p_passcode, gen_salt('bf', 10)), failed_attempts = 0,
          locked_until = null, updated_at = now()
      where id;
    return json_build_object('status', 'ok', 'owner_id', r.owner_id);
  end if;

  if crypt(p_passcode, r.passcode_hash) = r.passcode_hash then
    update public.app_passcode set failed_attempts = 0, locked_until = null where id;
    return json_build_object('status', 'ok', 'owner_id', r.owner_id);
  end if;

  if r.failed_attempts + 1 >= 5 then
    update public.app_passcode set failed_attempts = 0, locked_until = now() + interval '15 minutes' where id;
    return json_build_object('status', 'locked', 'seconds', 900);
  end if;

  update public.app_passcode set failed_attempts = r.failed_attempts + 1 where id;
  return json_build_object('status', 'wrong', 'remaining', 4 - r.failed_attempts);
end;
$$;

-- 已进入 App 的主人修改密码
create or replace function public.change_app_passcode(p_new text)
returns void
language plpgsql
security definer set search_path = public, extensions
as $$
begin
  if p_new is null or p_new !~ '^[0-9]{6}$' then
    raise exception 'invalid passcode' using errcode = '22023';
  end if;
  update public.app_passcode
    set passcode_hash = crypt(p_new, gen_salt('bf', 10)), failed_attempts = 0,
        locked_until = null, updated_at = now()
    where owner_id = (select auth.uid());
  if not found then
    raise exception 'not owner' using errcode = '42501';
  end if;
end;
$$;

-- ---------- 函数权限 ----------
revoke all on function public.capture_transaction(text, numeric, text, text, date, text, numeric, text, boolean, text) from public;
grant execute on function public.capture_transaction(text, numeric, text, text, date, text, numeric, text, boolean, text) to anon, authenticated;

revoke all on function public.capture_transactions_bulk(text, jsonb, text) from public;
grant execute on function public.capture_transactions_bulk(text, jsonb, text) to anon, authenticated;

revoke all on function public._move_transaction_account(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.set_transaction_account(uuid, uuid) from public, anon;
grant execute on function public.set_transaction_account(uuid, uuid) to authenticated;
revoke all on function public.capture_set_account(text, text, text) from public;
grant execute on function public.capture_set_account(text, text, text) to anon, authenticated;

revoke all on function public.update_transaction_details(uuid, numeric, text, date, text) from public, anon;
grant execute on function public.update_transaction_details(uuid, numeric, text, date, text) to authenticated;

revoke all on function public.capture_set_category(text, uuid, text, boolean) from public;
grant execute on function public.capture_set_category(text, uuid, text, boolean) to anon, authenticated;

revoke all on function public.app_passcode_login(text, boolean) from public, anon, authenticated;
grant execute on function public.app_passcode_login(text, boolean) to service_role;

revoke all on function public.change_app_passcode(text) from public, anon;
grant execute on function public.change_app_passcode(text) to authenticated;

revoke all on function public.app_passcode_state() from public;
grant execute on function public.app_passcode_state() to anon, authenticated;

-- ---------- 表权限（用连接串直接建表时，Supabase 不一定会自动授权给 API 角色） ----------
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

grant usage on schema public to anon, authenticated, service_role;
grant select on public.categories to anon;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant all on all tables in schema public to service_role;

-- ---------- 预设分类（只在全新的数据库里放一次） ----------
insert into public.categories (type, label_zh, sort_order)
select v.type::public.category_type, v.label_zh, v.sort_order
from (values
  ('income', '工资', 1),
  ('income', '奖金', 2),
  ('income', '投资收益', 3),
  ('income', '其他收入', 4),
  ('expense', '衣', 10),
  ('expense', '食', 11),
  ('expense', '住', 12),
  ('expense', '行', 13),
  ('expense', '其他支出', 19)
) as v(type, label_zh, sort_order)
where not exists (select 1 from public.categories);

-- ---------- 转账不算收支 + 利息分类（0023） ----------
-- 转账不算收支 + 利息分类
-- 转给朋友 / 朋友转来的钱、自己户口之间搬钱：余额照样变，但不算进收入和支出的统计。
-- 例外：对方是公司（店、餐厅、SDN BHD…），或者你自己写了备注 / 改了分类 → 照样算。
-- 扫 QR 付钱给小贩（DuitNow QR）是消费，照样算支出。

alter table public.transactions add column if not exists is_transfer boolean not null default false;
alter table public.profiles add column if not exists bank_name text; -- 银行上显示的你的名字，用来认出「转给自己」

insert into public.categories (type, label_zh, sort_order)
select 'income', '利息', 3
where not exists (select 1 from public.categories where type = 'income' and label_zh = '利息');

create or replace function public._is_transfer(
  p_user uuid, p_type public.category_type, p_merchant text, p_raw text, p_note text, p_category uuid
)
returns boolean
language plpgsql
stable
security definer set search_path = public
as $$
declare
  m text := lower(coalesce(p_merchant, ''));
  r text := lower(coalesce(p_raw, ''));
  rest text;
  pos int;
  who text;
  purpose text;
  me text;
begin
  -- 利息、股息、退款、回扣：是真的收入
  if (m || ' ' || r) ~ '\m(interest|faedah|hibah|dividend|cashback|refund|reversal)\M' then
    return false;
  end if;

  if m ~ '^(to|from)\s+.+\stransfer\M' and m !~ '\sqr\s+transfer\M' then
    -- PDF 账单：“To MOK WEI JIE Transfer Transfer Ref. ID:”（第二个 Transfer 是备注栏，没写就是默认的 Transfer）
    rest := regexp_replace(m, '^(to|from)\s+', '');
    pos := strpos(rest, ' transfer');
    who := trim(left(rest, pos - 1));
    purpose := trim(regexp_replace(substr(rest, pos + 9), 'ref\.?\s*id.*$', ''));
  elsif r ~ '\mpurpose\M' or r ~ 'duitnow\s*tr' or r ~ 'save pocket'
        or (p_type = 'income' and r ~ '(^|\n)\s*from\s' and r !~ 'duitnow qr') then
    -- 截图：转账页面有 Purpose 栏 / DuitNow Transfer；Pocket 之间搬钱；别人转进来
    who := trim(regexp_replace(m, '^(to|from)\s+', ''));
  else
    return false;
  end if;

  if r ~ 'duitnow qr' and r !~ '\mpurpose\M' then
    return false; -- 扫 QR 付钱 = 消费
  end if;

  -- 转给自己（自己的户口、Pocket、自己的名字）
  select nullif(lower(trim(bank_name)), '') into me from public.profiles where id = p_user;
  if who ~ '^(main account|ryt pocket|save pocket)'
     or (me is not null and (who like me || '%' or r ~ ('(^|\n)\s*' || me || '\s*(\n|$)')))
     or exists (select 1 from public.assets a where a.user_id = p_user and length(a.name) >= 3
                and who like lower(a.name) || '%') then
    return true;
  end if;

  -- 对方是公司 / 店 → 是真的买东西或真的收入
  if who ~ '\m(sdn|bhd|berhad|plt|enterprise|trading|restoran|restaurant|cafe|kopitiam|store|mart|services|ltd|company|resources|holdings|group|marketplace|shopee|lazada|grab)\M' then
    return false;
  end if;

  -- 你以前给这个人选过分类（不是「其他」）→ 你说了算
  if exists (select 1 from public.merchant_rules mr join public.categories c on c.id = mr.category_id
             where mr.user_id = p_user and mr.merchant_key = public.merchant_key(p_merchant)
               and c.label_zh not in ('其他支出', '其他收入')) then
    return false;
  end if;

  if p_type = 'income' then
    return true; -- 别人转给你的钱不算收入（工资请自己手动记）
  end if;

  -- 你转给人：写了用途的照算，没写的当转账
  if coalesce(trim(p_note), '') <> '' then
    return false;
  end if;
  if purpose is not null and purpose !~ '^(transfer|fund transfer|funds transfer|funds|payment|duitnow|trf|instant transfer|)$' then
    return false;
  end if;
  return true;
end;
$$;
revoke all on function public._is_transfer(uuid, public.category_type, text, text, text, uuid) from public, anon, authenticated;

create or replace function public._transactions_classify()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  v_name text;
  v_interest uuid;
begin
  if tg_op = 'INSERT' then
    -- 从截图通知里学你的名字：“Hi TONG EE SON, You've paid…”
    v_name := substring(coalesce(new.raw_text, '') from '(?:^|\s)Hi ([A-Z][A-Z .''/@-]{2,40}),');
    if v_name is not null then
      update public.profiles set bank_name = trim(v_name) where id = new.user_id and coalesce(bank_name, '') = '';
    end if;

    if new.source <> 'manual' then
      if new.type = 'income' and (coalesce(new.merchant, '') || ' ' || coalesce(new.raw_text, '')) ~* '\m(interest|faedah|hibah)\M' then
        select id into v_interest from public.categories where type = 'income' and label_zh = '利息';
        if v_interest is not null then new.category_id := v_interest; end if;
      end if;
      new.is_transfer := public._is_transfer(new.user_id, new.type, new.merchant, new.raw_text, new.note, new.category_id);
    end if;
  elsif new.is_transfer is not distinct from old.is_transfer and old.is_transfer then
    -- 你自己改了分类（不是「其他」）或写了备注 → 当成真的收支
    if (new.category_id is distinct from old.category_id
          and not exists (select 1 from public.categories where id = new.category_id and label_zh in ('其他支出', '其他收入')))
       or (coalesce(trim(new.note), '') <> '' and new.note is distinct from old.note) then
      new.is_transfer := false;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists transactions_classify on public.transactions;
create trigger transactions_classify before insert or update on public.transactions
for each row execute function public._transactions_classify();

-- ---------- 体检：紧急储备金自己填（0024） ----------
alter table public.financial_profile add column if not exists emergency_fund numeric(14,2);

-- ---------- 截图认出是转账时问用户（0025） ----------
create or replace function public.capture_set_transfer(p_token text, p_id uuid, p_transfer boolean)
returns json
language plpgsql
security definer set search_path = public
as $$
declare
  v_user uuid;
begin
  select user_id into v_user from public.capture_tokens
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  if v_user is null then
    raise exception 'invalid token' using errcode = '28000';
  end if;
  update public.transactions set is_transfer = p_transfer, needs_review = false
  where id = p_id and user_id = v_user;
  return json_build_object('is_transfer', p_transfer);
end;
$$;
revoke all on function public.capture_set_transfer(text, uuid, boolean) from public;
grant execute on function public.capture_set_transfer(text, uuid, boolean) to anon, authenticated;

-- 重复判断再加一条：同一个时间、同金额，而且对方（钱去的地方 / 从哪里来）也一样，才算重复
do $$
declare d text;
begin
  select pg_get_functiondef('public.capture_transaction(text,numeric,text,text,date,text,numeric,text,boolean,text)'::regprocedure) into d;
  if d not like '%merchant_key(merchant) = public.merchant_key(p_merchant)%' then
    d := replace(d,
      $r$      and source = 'screenshot'
      and position($r$,
      $r$      and source = 'screenshot'
      and public.merchant_key(merchant) = public.merchant_key(p_merchant)
      and position($r$);
    execute d;
  end if;
end $$;

-- 已经在用的人更新后：以前记的交易也补算一次「是不是转账」和「利息」分类。
-- 只做一次（做完在栏位上留记号），之后用户自己改过的不会被盖掉。
do $$
declare v_interest uuid;
begin
  if col_description('public.transactions'::regclass,
       (select attnum from pg_attribute where attrelid = 'public.transactions'::regclass and attname = 'is_transfer'))
     is distinct from 'backfilled-v1' then
    -- 从以前的截图学你的名字（转给自己的户口才认得出来）
    update public.profiles p set bank_name = x.name
    from (
      select distinct on (user_id) user_id,
             trim(substring(raw_text from '(?:^|\s)Hi ([A-Z][A-Z .''/@-]{2,40}),')) as name
      from public.transactions
      where raw_text ~ '(?:^|\s)Hi [A-Z][A-Z .''/@-]{2,40},'
      order by user_id, created_at desc
    ) x
    where p.id = x.user_id and coalesce(p.bank_name, '') = '';

    select id into v_interest from public.categories where type = 'income' and label_zh = '利息';
    if v_interest is not null then
      update public.transactions set category_id = v_interest
      where source <> 'manual' and type = 'income'
        and (coalesce(merchant, '') || ' ' || coalesce(raw_text, '')) ~* '\m(interest|faedah|hibah)\M';
    end if;

    update public.transactions t
    set is_transfer = public._is_transfer(t.user_id, t.type, t.merchant, t.raw_text, t.note, t.category_id)
    where t.source <> 'manual';

    comment on column public.transactions.is_transfer is 'backfilled-v1';
  end if;
end $$;

-- 户口分两层：银行（Maybank、CIMB、UOB…）→ 银行里面的户口（Savings、Current…）
-- 每个户口多一个「银行」；没填就是单独的户口（例如 现金、TNG）。
alter table public.assets add column if not exists bank text;

-- 截图认户口：同名的户口在好几间银行都有（例如都叫 Savings）时，看截图上写的是哪一间银行
create or replace function public._account_from_text(p_user uuid, p_raw_text text, p_type text default 'expense')
returns uuid
language plpgsql
stable security definer set search_path = public
as $$
declare
  v_text text := replace(' ' || regexp_replace(lower(coalesce(p_raw_text, '')), '\s+', ' ', 'g') || ' ', 'ryt pocket', 'main account');
  v_ids uuid[];
  v_keep uuid[];
  v_bank uuid[];
  v_dir text := case when p_type = 'income' then '[^a-z0-9](to|into|kepada|ke|至|转入)' else '[^a-z0-9](from|pay from|debit from|daripada|dari|从|转出)' end;
begin
  with a as (
    select id, regexp_replace(lower(trim(name)), '\s+', ' ', 'g') as n,
           nullif(regexp_replace(lower(trim(coalesce(bank, ''))), '\s+', ' ', 'g'), '') as b
    from public.assets where user_id = p_user
  ), m as (
    select id, n, b, regexp_replace(n, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g') as rx
    from a
    where length(n) >= 3
      and v_text ~ ('[^a-z0-9]' || regexp_replace(n, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g') || '[^a-z0-9]')
  ), longest as (
    select * from m where not exists (select 1 from m o where o.id <> m.id and length(o.n) > length(m.n) and position(m.n in o.n) > 0)
  )
  select array_agg(id),
         array_agg(id) filter (where v_text ~ (v_dir || '\W{0,3}' || rx || '[^a-z0-9]')),
         array_agg(id) filter (where b is not null and position(b in v_text) > 0)
    into v_ids, v_keep, v_bank
  from longest;

  if cardinality(v_ids) = 1 then return v_ids[1]; end if;
  if cardinality(v_keep) = 1 then return v_keep[1]; end if;
  if cardinality(v_bank) = 1 then return v_bank[1]; end if;
  return null;
end;
$$;
revoke all on function public._account_from_text(uuid, text, text) from public, anon, authenticated;

-- 快捷指令要列「哪一间银行 → 哪个户口」，用专属链接拿这个人的户口（只有名字和银行）
create or replace function public.capture_accounts(p_token text)
returns json
language plpgsql
stable security definer set search_path = public
as $$
declare v_user uuid;
begin
  select user_id into v_user from public.capture_tokens
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  if v_user is null then
    raise exception 'invalid token' using errcode = '28000';
  end if;
  return coalesce((select json_agg(json_build_object('name', name, 'bank', nullif(trim(coalesce(bank, '')), '')) order by created_at)
                   from public.assets where user_id = v_user), '[]'::json);
end;
$$;
revoke all on function public.capture_accounts(text) from public;
grant execute on function public.capture_accounts(text) to anon, authenticated;

-- 选户口：可以送「Maybank › Savings」（银行 › 户口），同名户口才分得清
create or replace function public.capture_set_account(p_token text, p_ids text, p_account_name text)
returns json
language plpgsql
security definer set search_path = public
as $$
declare
  v_user uuid;
  v_asset uuid;
  v_name text;
  v_id text;
  v_balance numeric;
  v_count int := 0;
  v_pick text := trim(coalesce(p_account_name, ''));
  v_bank text;
begin
  select user_id into v_user from public.capture_tokens
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  if v_user is null then
    raise exception 'invalid token' using errcode = '28000';
  end if;

  if position(' › ' in v_pick) > 0 then
    v_bank := trim(split_part(v_pick, ' › ', 1));
    v_pick := trim(substr(v_pick, position(' › ' in v_pick) + 3));
    select id, name into v_asset, v_name from public.assets
    where user_id = v_user and lower(trim(name)) = lower(v_pick) and lower(trim(coalesce(bank, ''))) = lower(v_bank)
    order by created_at limit 1;
  end if;
  if v_asset is null then
    select id, name into v_asset, v_name from public.assets
    where user_id = v_user and lower(trim(name)) = lower(v_pick)
    order by created_at limit 1;
  end if;
  if v_asset is null then
    raise exception 'unknown account' using errcode = '22023';
  end if;

  foreach v_id in array string_to_array(coalesce(p_ids, ''), ',') loop
    if trim(v_id) ~ '^[0-9a-fA-F-]{36}$' then
      v_balance := public._move_transaction_account(v_user, trim(v_id)::uuid, v_asset);
      if v_balance is not null then
        v_count := v_count + 1;
      end if;
    end if;
  end loop;

  select balance, case when nullif(trim(coalesce(bank, '')), '') is null then name else trim(bank) || ' · ' || name end
    into v_balance, v_name from public.assets where id = v_asset;
  return json_build_object('account', v_name, 'balance', v_balance, 'count', v_count);
end;
$$;

-- ---------- 0030 户口两边、别名、去重、每月预算 ----------
-- 户口别名、两边的账户、参考号去重、每月一笔预算。
-- 可以重复执行。部署时 setup.sql 末尾也会跑这段。

alter table public.assets add column if not exists aliases text[] not null default '{}';
alter table public.assets add column if not exists external_key text;
create unique index if not exists assets_user_external_key_idx
  on public.assets (user_id, external_key) where external_key is not null;

alter table public.transactions add column if not exists to_asset_id uuid references public.assets(id) on delete set null;
alter table public.transactions add column if not exists ref_id text;
alter table public.transactions add column if not exists external_id text;
alter table public.transactions add column if not exists account_hint text;
alter table public.transactions add column if not exists to_hint text;
alter table public.transactions add column if not exists needs_to_account boolean not null default false;
alter table public.transactions add column if not exists transfer_locked boolean not null default false;

create unique index if not exists transactions_user_external_id_idx
  on public.transactions (user_id, external_id) where external_id is not null;
create index if not exists transactions_user_ref_id_idx
  on public.transactions (user_id, ref_id) where ref_id is not null;

create table if not exists public.month_allowances (
  user_id uuid not null references auth.users(id) on delete cascade,
  month date not null,
  amount numeric(14,2) not null check (amount >= 0),
  primary key (user_id, month)
);
alter table public.month_allowances enable row level security;
drop policy if exists "month_allowances_all_own" on public.month_allowances;
create policy "month_allowances_all_own" on public.month_allowances
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

insert into public.categories (type, label_zh, icon, sort_order)
select v.type::public.category_type, v.label, v.icon, v.ord
from (values
  ('income', '收入', '💰', 0),
  ('expense', '奶茶/饮料', '🧋', 20),
  ('expense', '餐饮', '🍜', 21),
  ('expense', '交通', '🚗', 22),
  ('expense', '购物', '🛍️', 23),
  ('expense', '娱乐', '🎬', 24),
  ('expense', '账单', '📄', 25),
  ('expense', '日用', '🧴', 26),
  ('expense', '转账给人', '🎁', 27),
  ('expense', '其他', '🧾', 28),
  ('expense', '内部转账', '🔁', 29)
) as v(type, label, icon, ord)
where not exists (
  select 1 from public.categories c
  where c.type = v.type::public.category_type and c.label_zh = v.label
);

update public.categories c
set icon = v.icon
from (values
  ('收入', '💰'),
  ('奶茶/饮料', '🧋'),
  ('餐饮', '🍜'),
  ('交通', '🚗'),
  ('购物', '🛍️'),
  ('娱乐', '🎬'),
  ('账单', '📄'),
  ('日用', '🧴'),
  ('转账给人', '🎁'),
  ('其他', '🧾'),
  ('内部转账', '🔁')
) as v(label, icon)
where c.label_zh = v.label and c.icon is null;

-- 别名和户口名一起认。Save Pocket 每人口袋都有，不能拿来认。
-- Ryt Pocket 是单独的口袋，不是主户口。
create or replace function public._account_from_text(p_user uuid, p_raw_text text, p_type text default 'expense')
returns uuid
language plpgsql
stable
security definer set search_path = public
as $$
declare
  v_text text := ' ' || regexp_replace(lower(coalesce(p_raw_text, '')), '\s+', ' ', 'g') || ' ';
  v_ids uuid[];
  v_keep uuid[];
  v_dir text := case when p_type = 'income' then '[^a-z0-9](to|into|kepada|ke|至|转入)' else '[^a-z0-9](from|pay from|debit from|daripada|dari|从|转出)' end;
begin
  with names as (
    select id, regexp_replace(lower(trim(label)), '\s+', ' ', 'g') as n
    from (
      select id, name as label from public.assets where user_id = p_user
      union all
      select a.id, alias
      from public.assets a
      cross join lateral unnest(coalesce(a.aliases, '{}')) as alias
      where a.user_id = p_user
    ) s
    where length(regexp_replace(lower(trim(label)), '\s+', ' ', 'g')) >= 3
      and regexp_replace(lower(trim(label)), '\s+', ' ', 'g') not in ('save pocket', 'ryt', 'ryt bank', 'account', 'savings')
  ), m as (
    select id, n, regexp_replace(n, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g') as rx
    from names
    where v_text ~ ('[^a-z0-9]' || regexp_replace(n, '([.^$*+?()\[\]{}|\\-])', '\\\1', 'g') || '[^a-z0-9]')
  ), longest as (
    select * from m where not exists (
      select 1 from m o where o.id <> m.id and length(o.n) > length(m.n) and position(m.n in o.n) > 0
    )
  )
  select array_agg(distinct id),
         array_agg(distinct id) filter (where v_text ~ (v_dir || '\W{0,3}' || rx || '[^a-z0-9]'))
    into v_ids, v_keep
  from longest;

  if cardinality(v_ids) = 1 then return v_ids[1]; end if;
  if cardinality(v_keep) = 1 then return v_keep[1]; end if;
  return null;
end;
$$;
revoke all on function public._account_from_text(uuid, text, text) from public, anon, authenticated;

create or replace function public._remember_alias(p_user uuid, p_asset uuid, p_alias text)
returns void
language plpgsql
security definer set search_path = public
as $$
declare
  v_alias text := nullif(trim(regexp_replace(coalesce(p_alias, ''), '\s+', ' ', 'g')), '');
  v_key text;
  v_me text;
begin
  if v_alias is null or char_length(v_alias) < 2 or char_length(v_alias) > 40 then
    return;
  end if;
  v_key := lower(v_alias);
  if v_key in (
    'save pocket', 'main account', 'main savings', 'savings account', 'savings',
    'account', 'wallet', 'debit card', 'credit card', 'card', 'transfer', 'duitnow', 'payment', 'qr', 'ryt', 'ryt bank'
  ) then
    return;
  end if;
  select nullif(lower(trim(bank_name)), '') into v_me from public.profiles where id = p_user;
  if v_me is not null and v_key = v_me then
    return;
  end if;
  if regexp_replace(v_key, '[^a-z]', '', 'g') in ('tongeeson', 'eeson') then
    return;
  end if;
  if not exists (select 1 from public.assets where id = p_asset and user_id = p_user) then
    return;
  end if;
  update public.assets
    set aliases = (
      select coalesce(array_agg(distinct item), '{}')
      from unnest(coalesce(aliases, '{}') || array[v_alias]) as item
      where length(trim(item)) > 0
    )
    where id = p_asset and user_id = p_user
      and not exists (
        select 1 from unnest(coalesce(aliases, '{}')) existing where lower(trim(existing)) = v_key
      );
end;
$$;
revoke all on function public._remember_alias(uuid, uuid, text) from public, anon, authenticated;

-- 转给别人算支出（转账给人）。只有自己的户口 / 自己的名字才是内部转账。
create or replace function public._is_transfer(
  p_user uuid, p_type public.category_type, p_merchant text, p_raw text, p_note text, p_category uuid
)
returns boolean
language plpgsql
stable
security definer set search_path = public
as $$
declare
  m text := lower(coalesce(p_merchant, ''));
  r text := lower(coalesce(p_raw, ''));
  rest text;
  pos int;
  who text;
  purpose text;
  me text;
  v_label text;
begin
  select label_zh into v_label from public.categories where id = p_category;
  if v_label = '内部转账' then
    return true;
  end if;
  if v_label = '转账给人' then
    return false;
  end if;

  if (m || ' ' || r) ~ '\m(interest|faedah|hibah|dividend|cashback|refund|reversal)\M' then
    return false;
  end if;

  if m ~ '^(to|from)\s+.+\stransfer\M' and m !~ '\sqr\s+transfer\M' then
    rest := regexp_replace(m, '^(to|from)\s+', '');
    pos := strpos(rest, ' transfer');
    who := trim(left(rest, pos - 1));
    purpose := trim(regexp_replace(substr(rest, pos + 9), 'ref\.?\s*id.*$', ''));
  elsif r ~ '\mpurpose\M' or r ~ 'duitnow\s*tr' or r ~ 'save pocket'
        or (p_type = 'income' and r ~ '(^|\n)\s*from\s' and r !~ 'duitnow qr') then
    who := trim(regexp_replace(m, '^(to|from)\s+', ''));
  else
    return false;
  end if;

  if r ~ 'duitnow qr' and r !~ '\mpurpose\M' then
    return false;
  end if;

  select nullif(lower(trim(bank_name)), '') into me from public.profiles where id = p_user;
  if who ~ '^(main account|ryt pocket|save pocket)'
     or (me is not null and (who like me || '%' or r ~ ('(^|\n)\s*' || me || '\s*(\n|$)')))
     or exists (
       select 1 from public.assets a
       where a.user_id = p_user and length(a.name) >= 3 and who like lower(a.name) || '%'
     )
     or exists (
       select 1 from public.assets a
       cross join lateral unnest(coalesce(a.aliases, '{}')) alias
       where a.user_id = p_user and length(trim(alias)) >= 3
         and lower(trim(alias)) not in ('save pocket', 'ryt', 'ryt bank')
         and who like lower(trim(alias)) || '%'
     ) then
    return true;
  end if;

  if who ~ '\m(sdn|bhd|berhad|plt|enterprise|trading|restoran|restaurant|cafe|kopitiam|store|mart|services|ltd|company|resources|holdings|group|marketplace|shopee|lazada|grab)\M' then
    return false;
  end if;

  if exists (
    select 1 from public.merchant_rules mr
    join public.categories c on c.id = mr.category_id
    where mr.user_id = p_user and mr.merchant_key = public.merchant_key(p_merchant)
      and c.label_zh not in ('其他支出', '其他收入', '其他')
  ) then
    return false;
  end if;

  if p_type = 'income' then
    return true;
  end if;

  -- 转给别人：算支出，归到「转账给人」
  return false;
end;
$$;
revoke all on function public._is_transfer(uuid, public.category_type, text, text, text, uuid) from public, anon, authenticated;

create or replace function public._transactions_classify()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  v_name text;
  v_interest uuid;
  v_label text;
begin
  if tg_op = 'INSERT' then
    v_name := substring(coalesce(new.raw_text, '') from '(?:^|\s)Hi ([A-Z][A-Z .''/@-]{2,40}),');
    if v_name is not null then
      update public.profiles set bank_name = trim(v_name) where id = new.user_id and coalesce(bank_name, '') = '';
    end if;

    if new.source <> 'manual' and new.source <> 'statement' and not coalesce(new.transfer_locked, false) then
      if new.type = 'income' and (coalesce(new.merchant, '') || ' ' || coalesce(new.raw_text, '')) ~* '\m(interest|faedah|hibah)\M' then
        select id into v_interest from public.categories where type = 'income' and label_zh = '利息';
        if v_interest is not null then new.category_id := v_interest; end if;
      end if;
      new.is_transfer := public._is_transfer(new.user_id, new.type, new.merchant, new.raw_text, new.note, new.category_id);
    end if;
  elsif tg_op = 'UPDATE' then
    select label_zh into v_label from public.categories where id = new.category_id;
    if new.category_id is distinct from old.category_id and v_label = '内部转账' then
      new.is_transfer := true;
      new.transfer_locked := true;
    elsif new.category_id is distinct from old.category_id and v_label = '转账给人' then
      new.is_transfer := false;
      new.transfer_locked := true;
    elsif new.category_id is distinct from old.category_id and old.is_transfer
          and v_label not in ('其他支出', '其他收入', '其他') then
      new.is_transfer := false;
    elsif new.is_transfer is not distinct from old.is_transfer and old.is_transfer
          and not coalesce(new.transfer_locked, false)
          and coalesce(trim(new.note), '') <> '' and new.note is distinct from old.note then
      new.is_transfer := false;
    end if;
  end if;
  return new;
end;
$$;

drop function if exists public.capture_transaction(text, numeric, text, text, date, text, numeric, text, boolean, text);

create or replace function public.capture_transaction(
  p_token text,
  p_amount numeric,
  p_merchant text,
  p_category_label text,
  p_occurred_on date,
  p_raw_text text,
  p_original_amount numeric default null,
  p_original_currency text default null,
  p_uncertain boolean default false,
  p_type text default 'expense',
  p_ref_id text default null,
  p_from_asset uuid default null,
  p_to_asset uuid default null,
  p_internal boolean default null,
  p_hint text default null,
  p_to_hint text default null,
  p_external_id text default null,
  p_resolved boolean default false,
  p_soft_dedupe boolean default true
)
returns json
language plpgsql
security definer set search_path = public
as $$
declare
  v_user uuid;
  v_asset uuid;
  v_ask_account boolean;
  v_income_asset uuid;
  v_need_account boolean := false;
  v_need_to boolean := false;
  v_accounts int;
  v_named uuid;
  v_from uuid;
  v_to uuid;
  v_type public.category_type := case when p_type = 'income' then 'income' else 'expense' end;
  v_fallback text := case when p_type = 'income' then '收入' else '其他' end;
  v_legacy text := case when p_type = 'income' then '其他收入' else '其他支出' end;
  v_category uuid;
  v_learned boolean := false;
  v_review boolean;
  v_label text;
  v_id uuid;
  v_ref text;
  v_internal boolean;
  v_lock boolean;
  v_is_list boolean;
  v_amount numeric := round(p_amount, 2);
begin
  select user_id, default_asset_id, ask_account, income_asset_id
    into v_user, v_asset, v_ask_account, v_income_asset
  from public.capture_tokens
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');

  if v_user is null then
    raise exception 'invalid token' using errcode = '28000';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'invalid amount' using errcode = '22023';
  end if;

  if nullif(trim(coalesce(p_external_id, '')), '') is not null then
    select id into v_id from public.transactions
    where user_id = v_user and external_id = trim(p_external_id)
    limit 1;
    if v_id is not null then
      return json_build_object('id', v_id, 'duplicate', true);
    end if;
  end if;

  v_is_list := (
    select count(*) from regexp_matches(coalesce(p_raw_text, ''), '[-−–+]\s*(?:RM|MYR)', 'gi')
  ) >= 2;

  v_ref := nullif(upper(trim(coalesce(p_ref_id, ''))), '');
  if v_ref is null and not v_is_list then
    v_ref := upper((regexp_match(
      coalesce(p_raw_text, ''),
      '(?i)(?:reference(?:\s*id|\s*no\.?|\s*number)?|ref\.?\s*(?:id|no\.?|number)?|transaction\s*id)\s*[:：#]?\s*([A-Z0-9]{8,})'
    ))[1]);
  end if;
  if v_ref is null and not v_is_list then
    v_ref := upper((regexp_match(upper(coalesce(p_raw_text, '')), '(?:^|[^A-Z0-9])(\d{6}[A-Z0-9]{8,24})(?:[^A-Z0-9]|$)'))[1]);
  end if;
  if v_ref is not null and (v_ref !~ '[A-Z]' or v_ref !~ '[0-9]') then
    v_ref := null;
  end if;
  if v_ref is not null then
    select id into v_id from public.transactions
    where user_id = v_user
      and (
        ref_id = v_ref
        or position(v_ref in upper(coalesce(raw_text, ''))) > 0
      )
    limit 1;
    if v_id is not null then
      return json_build_object('id', v_id, 'duplicate', true);
    end if;
  end if;

  -- 同一张画面又敲了一次：没有参考号时，大约 10 分钟内同金额、同对方，算已经记过
  if coalesce(p_soft_dedupe, true) and not v_is_list and public.merchant_key(p_merchant) <> '' then
    select id into v_id from public.transactions
    where user_id = v_user
      and amount = v_amount
      and public.merchant_key(merchant) = public.merchant_key(p_merchant)
      and created_at > now() - interval '10 minutes'
      and occurred_on = coalesce(p_occurred_on, current_date)
    limit 1;
    if v_id is not null then
      return json_build_object('id', v_id, 'duplicate', true);
    end if;
  end if;

  if not v_is_list and substring(coalesce(p_raw_text, '') from '(\d{1,2}:\d{2}\s*[AaPp][Mm])') is not null then
    select id into v_id from public.transactions
    where user_id = v_user and type = v_type and amount = v_amount
      and occurred_on = coalesce(p_occurred_on, current_date)
      and source = 'screenshot'
      and public.merchant_key(merchant) = public.merchant_key(p_merchant)
      and position(
        upper(regexp_replace(substring(p_raw_text from '(\d{1,2}:\d{2}\s*[AaPp][Mm])'), '\s+', '', 'g'))
        in upper(regexp_replace(coalesce(raw_text, ''), '\s+', '', 'g'))
      ) > 0
    limit 1;
    if v_id is not null then
      return json_build_object('id', v_id, 'duplicate', true);
    end if;
  end if;

  if public.merchant_key(p_merchant) <> '' then
    select r.category_id into v_category
    from public.merchant_rules r
    join public.categories c on c.id = r.category_id and c.type = v_type
    where r.user_id = v_user and r.merchant_key = public.merchant_key(p_merchant);
    v_learned := v_category is not null;
  end if;

  if v_category is null then
    select id into v_category from public.categories
    where type = v_type and label_zh = coalesce(nullif(trim(p_category_label), ''), v_fallback)
    limit 1;
  end if;
  if v_category is null then
    select id into v_category from public.categories
    where type = v_type and label_zh = v_fallback limit 1;
  end if;
  if v_category is null then
    select id into v_category from public.categories
    where type = v_type and label_zh = v_legacy limit 1;
  end if;
  select label_zh into v_label from public.categories where id = v_category;

  v_internal := coalesce(p_internal, false) or v_label = '内部转账';
  v_lock := v_internal or v_label = '转账给人';

  v_from := p_from_asset;
  v_to := p_to_asset;
  if v_from is not null and not exists (select 1 from public.assets where id = v_from and user_id = v_user) then
    v_from := null;
  end if;
  if v_to is not null and not exists (select 1 from public.assets where id = v_to and user_id = v_user) then
    v_to := null;
  end if;

  if v_internal then
    select count(*) into v_accounts from public.assets where user_id = v_user;
    if v_from is null and v_accounts = 1 then
      select id into v_from from public.assets where user_id = v_user;
    end if;
    v_asset := v_from;
    v_need_account := v_from is null and v_accounts > 1;
    v_need_to := v_to is null and v_accounts > 0;
  else
    if v_type = 'income' then
      v_named := coalesce(v_to, v_from);
    else
      v_named := coalesce(v_from, v_to);
    end if;
    if v_named is null and not coalesce(p_resolved, false) and (v_ask_account or v_asset is not null) then
      v_named := public._account_from_text(v_user, p_raw_text, p_type);
    end if;
    if v_named is not null then
      v_asset := v_named;
    elsif v_ask_account or coalesce(p_resolved, false) then
      v_asset := null;
      select count(*) into v_accounts from public.assets where user_id = v_user;
      if v_accounts = 1 then
        select id into v_asset from public.assets where user_id = v_user;
      elsif v_accounts > 1 and (v_ask_account or coalesce(p_resolved, false)) then
        v_need_account := true;
      end if;
    end if;
    if v_named is null and v_type = 'income' and v_income_asset is not null and v_label is distinct from '工资' then
      v_asset := v_income_asset;
      v_need_account := false;
    end if;
  end if;

  v_review := coalesce(p_uncertain, false) and not v_learned and not v_internal and v_label is distinct from '转账给人';

  insert into public.transactions (
    user_id, category_id, type, amount, occurred_on, note, merchant, asset_id, to_asset_id,
    source, raw_text, original_amount, original_currency, needs_review, needs_account, needs_to_account,
    ref_id, external_id, account_hint, to_hint, is_transfer, transfer_locked
  ) values (
    v_user, v_category, v_type, v_amount, coalesce(p_occurred_on, current_date),
    null, nullif(trim(p_merchant), ''),
    case when v_internal then v_from else v_asset end,
    case when v_internal then v_to else null end,
    'screenshot', left(p_raw_text, 4000),
    p_original_amount, nullif(upper(trim(p_original_currency)), ''),
    v_review, v_need_account, v_need_to,
    v_ref, nullif(trim(coalesce(p_external_id, '')), ''),
    case when v_need_account then nullif(trim(coalesce(p_hint, '')), '') else null end,
    case when v_need_to then nullif(trim(coalesce(p_to_hint, '')), '') else null end,
    v_internal, v_lock
  )
  returning id into v_id;

  if v_internal then
    if v_from is not null then
      update public.assets set balance = balance - v_amount, updated_at = now() where id = v_from;
    end if;
    if v_to is not null then
      update public.assets set balance = balance + v_amount, updated_at = now() where id = v_to;
    end if;
  elsif v_asset is not null then
    update public.assets
      set balance = balance + (case when v_type = 'income' then 1 else -1 end) * v_amount,
          updated_at = now()
      where id = v_asset;
  end if;

  update public.capture_tokens set last_used_at = now() where user_id = v_user;

  return json_build_object(
    'id', v_id,
    'type', v_type,
    'category', v_label,
    'learned', v_learned,
    'needs_review', v_review,
    'needs_account', v_need_account,
    'needs_to_account', v_need_to,
    'is_transfer', (select is_transfer from public.transactions where id = v_id),
    'confident', v_internal,
    'account', (
      select case when nullif(trim(coalesce(bank, '')), '') is null then name else trim(bank) || ' · ' || name end
      from public.assets where id = case when v_internal then v_from else v_asset end
    ),
    'to_account', (
      select case when nullif(trim(coalesce(bank, '')), '') is null then name else trim(bank) || ' · ' || name end
      from public.assets where id = v_to
    ),
    'accounts', case when v_need_account then
      (select json_agg(name order by created_at) from public.assets where user_id = v_user) end
  );
end;
$$;

revoke all on function public.capture_transaction(text, numeric, text, text, date, text, numeric, text, boolean, text, text, uuid, uuid, boolean, text, text, text, boolean, boolean) from public;
grant execute on function public.capture_transaction(text, numeric, text, text, date, text, numeric, text, boolean, text, text, uuid, uuid, boolean, text, text, text, boolean, boolean) to anon, authenticated;

create or replace function public.capture_transactions_bulk(p_token text, p_items jsonb, p_raw_text text)
returns json
language plpgsql
security definer set search_path = public
as $$
declare
  v_user uuid;
  v_item jsonb;
  v_amount numeric;
  v_date date;
  v_merchant text;
  v_type public.category_type;
  v_existing int;
  v_one json;
  v_results jsonb := '[]'::jsonb;
  v_added int := 0;
  v_skipped int := 0;
begin
  select user_id into v_user from public.capture_tokens
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  if v_user is null then
    raise exception 'invalid token' using errcode = '28000';
  end if;

  for v_item in select value from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    v_amount := round((v_item->>'amount')::numeric, 2);
    v_date := coalesce((v_item->>'date')::date, current_date);
    v_merchant := v_item->>'merchant';
    v_type := case when v_item->>'type' = 'income' then 'income' else 'expense' end;
    if v_amount is null or v_amount <= 0 then
      continue;
    end if;

    select count(*) into v_existing from public.transactions
    where user_id = v_user and type = v_type and occurred_on = v_date and amount = v_amount
      and public.merchant_key(merchant) = public.merchant_key(v_merchant);

    if v_existing >= coalesce((v_item->>'nth')::int, 1) then
      v_skipped := v_skipped + 1;
      v_results := v_results || jsonb_build_object('skipped', true);
    else
      v_one := public.capture_transaction(
        p_token, v_amount, v_merchant, v_item->>'category', v_date, p_raw_text,
        null, null, coalesce((v_item->>'uncertain')::boolean, false), v_type::text);
      if coalesce((v_one->>'duplicate')::boolean, false) then
        v_skipped := v_skipped + 1;
        v_results := v_results || jsonb_build_object('skipped', true, 'duplicate', true);
      else
        v_added := v_added + 1;
        v_results := v_results || (v_one::jsonb || jsonb_build_object('skipped', false));
      end if;
    end if;
  end loop;

  return json_build_object('results', v_results, 'added', v_added, 'skipped', v_skipped);
end;
$$;

revoke all on function public.capture_transactions_bulk(text, jsonb, text) from public;
grant execute on function public.capture_transactions_bulk(text, jsonb, text) to anon, authenticated;

create or replace function public.capture_accounts(p_token text)
returns json
language plpgsql
stable security definer set search_path = public
as $$
declare
  v_user uuid;
begin
  select user_id into v_user from public.capture_tokens
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  if v_user is null then
    raise exception 'invalid token' using errcode = '28000';
  end if;
  return json_build_object(
    'self_name', (select bank_name from public.profiles where id = v_user),
    'accounts', coalesce((
      select json_agg(json_build_object(
        'id', id,
        'name', name,
        'bank', nullif(trim(coalesce(bank, '')), ''),
        'aliases', coalesce(aliases, '{}')
      ) order by created_at)
      from public.assets where user_id = v_user
    ), '[]'::json)
  );
end;
$$;
revoke all on function public.capture_accounts(text) from public;
grant execute on function public.capture_accounts(text) to anon, authenticated;

create or replace function public.capture_set_account(p_token text, p_ids text, p_account_name text)
returns json
language plpgsql
security definer set search_path = public
as $$
declare
  v_user uuid;
  v_asset uuid;
  v_name text;
  v_id text;
  v_balance numeric;
  v_count int := 0;
  v_pick text := trim(coalesce(p_account_name, ''));
  v_bank text;
  v_hint text;
begin
  select user_id into v_user from public.capture_tokens
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  if v_user is null then
    raise exception 'invalid token' using errcode = '28000';
  end if;

  if position(' › ' in v_pick) > 0 then
    v_bank := trim(split_part(v_pick, ' › ', 1));
    v_pick := trim(substr(v_pick, position(' › ' in v_pick) + 3));
    select id, name into v_asset, v_name from public.assets
    where user_id = v_user and lower(trim(name)) = lower(v_pick) and lower(trim(coalesce(bank, ''))) = lower(v_bank)
    order by created_at limit 1;
  end if;
  if v_asset is null then
    select id, name into v_asset, v_name from public.assets
    where user_id = v_user and lower(trim(name)) = lower(v_pick)
    order by created_at limit 1;
  end if;
  if v_asset is null then
    raise exception 'unknown account' using errcode = '22023';
  end if;

  foreach v_id in array string_to_array(coalesce(p_ids, ''), ',') loop
    if trim(v_id) ~ '^[0-9a-fA-F-]{36}$' then
      select account_hint into v_hint from public.transactions where id = trim(v_id)::uuid and user_id = v_user;
      v_balance := public._move_transaction_account(v_user, trim(v_id)::uuid, v_asset);
      if v_balance is not null then
        v_count := v_count + 1;
        if v_hint is not null then
          perform public._remember_alias(v_user, v_asset, v_hint);
        end if;
      end if;
    end if;
  end loop;

  select balance, case when nullif(trim(coalesce(bank, '')), '') is null then name else trim(bank) || ' · ' || name end
    into v_balance, v_name from public.assets where id = v_asset;
  return json_build_object('account', v_name, 'balance', v_balance, 'count', v_count);
end;
$$;
revoke all on function public.capture_set_account(text, text, text) from public;
grant execute on function public.capture_set_account(text, text, text) to anon, authenticated;

create or replace function public.assign_transaction_leg(p_id uuid, p_asset_id uuid, p_side text)
returns numeric
language plpgsql
security definer set search_path = public
as $$
declare
  t public.transactions%rowtype;
  v_user uuid := (select auth.uid());
  v_balance numeric;
begin
  if v_user is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  if coalesce(p_side, 'from') <> 'to' then
    v_balance := public._move_transaction_account(v_user, p_id, p_asset_id);
    select * into t from public.transactions where id = p_id and user_id = v_user;
    if t.id is not null and p_asset_id is not null and t.account_hint is not null then
      perform public._remember_alias(v_user, p_asset_id, t.account_hint);
    end if;
    return v_balance;
  end if;

  select * into t from public.transactions where id = p_id and user_id = v_user for update;
  if not found then
    return null;
  end if;
  if p_asset_id is not null and not exists (select 1 from public.assets where id = p_asset_id and user_id = v_user) then
    return null;
  end if;
  if t.to_asset_id is distinct from p_asset_id then
    if t.to_asset_id is not null then
      update public.assets set balance = balance - t.amount, updated_at = now() where id = t.to_asset_id;
    end if;
    if p_asset_id is not null then
      update public.assets set balance = balance + t.amount, updated_at = now() where id = p_asset_id;
    end if;
    update public.transactions set to_asset_id = p_asset_id, needs_to_account = false where id = p_id;
    if p_asset_id is not null and t.to_hint is not null then
      perform public._remember_alias(v_user, p_asset_id, t.to_hint);
    end if;
  else
    update public.transactions set needs_to_account = false where id = p_id;
  end if;
  select balance into v_balance from public.assets where id = p_asset_id;
  return v_balance;
end;
$$;
revoke all on function public.assign_transaction_leg(uuid, uuid, text) from public, anon;
grant execute on function public.assign_transaction_leg(uuid, uuid, text) to authenticated;

create or replace function public.update_transaction_details(
  p_id uuid,
  p_amount numeric,
  p_merchant text,
  p_occurred_on date,
  p_note text
)
returns void
language plpgsql
security definer set search_path = public
as $$
declare
  t public.transactions%rowtype;
  v_amount numeric := round(p_amount, 2);
begin
  select * into t from public.transactions
  where id = p_id and user_id = (select auth.uid()) for update;
  if not found then
    raise exception 'transaction not found' using errcode = '22023';
  end if;
  if v_amount is null or v_amount <= 0 then
    raise exception 'invalid amount' using errcode = '22023';
  end if;

  if t.asset_id is not null and v_amount <> t.amount then
    update public.assets
      set balance = balance + (v_amount - t.amount) * (case when t.is_transfer then -1 when t.type = 'income' then 1 else -1 end),
          updated_at = now()
      where id = t.asset_id;
  end if;
  if t.to_asset_id is not null and v_amount <> t.amount then
    update public.assets
      set balance = balance + (v_amount - t.amount),
          updated_at = now()
      where id = t.to_asset_id;
  end if;

  update public.transactions
    set amount = v_amount,
        merchant = nullif(trim(coalesce(p_merchant, '')), ''),
        occurred_on = coalesce(p_occurred_on, t.occurred_on),
        note = nullif(trim(coalesce(p_note, '')), '')
    where id = p_id;
end;
$$;
revoke all on function public.update_transaction_details(uuid, numeric, text, date, text) from public, anon;
grant execute on function public.update_transaction_details(uuid, numeric, text, date, text) to authenticated;

grant select, insert, update, delete on public.month_allowances to authenticated;
grant all on public.month_allowances to service_role;
