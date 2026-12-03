-- Ryt Pocket 当成 Main Account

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
