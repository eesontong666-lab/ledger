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
