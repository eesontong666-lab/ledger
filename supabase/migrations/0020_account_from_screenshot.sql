-- 截图上出现自己账户的名字时，不管什么模式都记到那个账户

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
  v_text text := ' ' || regexp_replace(lower(coalesce(p_raw_text, '')), '\s+', ' ', 'g') || ' ';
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
    'account', (select name from public.assets where id = v_asset),
    'accounts', case when v_need_account then
      (select json_agg(name order by created_at) from public.assets where user_id = v_user) end);
end;
$$;
