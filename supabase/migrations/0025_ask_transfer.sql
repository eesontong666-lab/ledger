-- 截图认出是转账时，手机弹出选单问：普通转账还是要记收支
-- 1) capture_transaction 的回复里多带 is_transfer
do $$
declare d text;
begin
  select pg_get_functiondef('public.capture_transaction(text,numeric,text,text,date,text,numeric,text,boolean,text)'::regprocedure) into d;
  if d not like '%''is_transfer''%' then
    d := replace(d, $r$'needs_account', v_need_account,$r$,
                 $r$'needs_account', v_need_account, 'is_transfer', (select is_transfer from public.transactions where id = v_id),$r$);
    execute d;
  end if;
end $$;

-- 2) 用户在选单里选了之后，标成转账或算收支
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
