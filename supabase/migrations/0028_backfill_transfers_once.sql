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
