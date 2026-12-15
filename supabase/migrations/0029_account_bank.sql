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
