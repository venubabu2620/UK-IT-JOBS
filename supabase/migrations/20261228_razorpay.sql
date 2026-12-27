-- Payments move from Stripe to Razorpay. Prices stay in pounds: £4.99/month and £3.99.
-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to run again.
-- The old stripe_ columns stay, so nothing already saved is lost.

alter table public.cv_plans add column if not exists razorpay_subscription_id text;
alter table public.cv_plans add column if not exists pro_cancelling boolean not null default false;
create unique index if not exists cv_plans_razorpay_subscription_id_key on public.cv_plans (razorpay_subscription_id);

alter table public.cv_template_purchases add column if not exists razorpay_order_id text;
create unique index if not exists cv_template_purchases_razorpay_order_id_key on public.cv_template_purchases (razorpay_order_id);

-- This column now holds the payment id from either company.
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'cv_pro_payments' and column_name = 'stripe_invoice_id') then
    alter table public.cv_pro_payments rename column stripe_invoice_id to payment_ref;
  end if;
end $$;

-- Same as before, plus one spare day on an active plan, so a member is not locked out
-- while Razorpay takes the monthly renewal. A cancelled plan gets no spare day.
create or replace function public.use_cv_check() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  row public.cv_plans;
  pro boolean;
begin
  if uid is null then
    return jsonb_build_object('allowed', false, 'reason', 'not_signed_in');
  end if;

  insert into public.cv_plans (user_id) values (uid) on conflict (user_id) do nothing;
  select * into row from public.cv_plans where user_id = uid for update;

  pro := row.pro_status in ('active', 'trialing') and row.pro_until is not null
    and row.pro_until + (case when row.pro_cancelling then interval '0' else interval '1 day' end) > now();

  if pro then
    return jsonb_build_object('allowed', true, 'is_pro', true,
      'free_checks_used', row.free_checks_used, 'free_checks_limit', public.cv_free_check_limit());
  end if;

  if row.free_checks_used < public.cv_free_check_limit() then
    update public.cv_plans set free_checks_used = free_checks_used + 1, updated_at = now()
      where user_id = uid returning * into row;
    return jsonb_build_object('allowed', true, 'is_pro', false,
      'free_checks_used', row.free_checks_used, 'free_checks_limit', public.cv_free_check_limit());
  end if;

  return jsonb_build_object('allowed', false, 'is_pro', false, 'reason', 'limit_reached',
    'free_checks_used', row.free_checks_used, 'free_checks_limit', public.cv_free_check_limit());
end $$;

revoke all on function public.use_cv_check() from public, anon;
grant execute on function public.use_cv_check() to authenticated;
