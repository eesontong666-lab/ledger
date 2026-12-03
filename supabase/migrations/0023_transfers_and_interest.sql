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
