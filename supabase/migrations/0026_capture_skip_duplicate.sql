-- 同一张截图敲两次：截图上的参考编号（Ryt 是 15 位，例如 2612038296F428B）以前记过就不再记
do $$
declare d text;
begin
  select pg_get_functiondef('public.capture_transaction(text,numeric,text,text,date,text,numeric,text,boolean,text)'::regprocedure) into d;
  if d not like '%''duplicate''%' then
    d := replace(d,
      $r$    raise exception 'invalid amount' using errcode = '22023';
  end if;$r$,
      $r$    raise exception 'invalid amount' using errcode = '22023';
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
  end if;$r$);
    execute d;
  end if;
end $$;
