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
