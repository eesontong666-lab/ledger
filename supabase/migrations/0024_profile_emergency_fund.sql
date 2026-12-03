-- 体检：紧急储备金自己填
alter table public.financial_profile add column if not exists emergency_fund numeric(14,2);
