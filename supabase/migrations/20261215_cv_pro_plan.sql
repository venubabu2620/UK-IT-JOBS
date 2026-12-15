-- Plan 1: AI CV Studio Pro (£4.99/month) + 3 free checks per account.
-- Run once in Supabase: SQL Editor > New query > paste > Run.

create table if not exists public.cv_plans (
  user_id                uuid primary key references auth.users (id) on delete cascade,
  free_checks_used       integer not null default 0,
  stripe_customer_id     text unique,
  stripe_subscription_id text,
  pro_status             text,          -- Stripe subscription status: active, trialing, past_due, canceled, ...
  pro_until              timestamptz,   -- end of the current paid month
  updated_at             timestamptz not null default now()
);

alter table public.cv_plans enable row level security;

-- Signed-in users can read their own row (to show "2 of 3 free checks left" / "Pro").
-- Nobody can insert/update/delete from the browser: only the functions below and the
-- Stripe webhook (service role) change this table.
drop policy if exists "Users read own cv plan" on public.cv_plans;
create policy "Users read own cv plan" on public.cv_plans
  for select to authenticated using (auth.uid() = user_id);

-- Free checks allowed before Pro is needed.
create or replace function public.cv_free_check_limit() returns integer
language sql immutable as $$ select 3 $$;

-- Called by the cv-analyser edge function (with the user's login) BEFORE running the AI.
-- Pro members: always allowed. Others: allowed while free_checks_used < 3, and the
-- counter goes up by one. Returns json: {allowed, is_pro, free_checks_used, free_checks_limit}.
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

  pro := row.pro_status in ('active', 'trialing') and row.pro_until is not null and row.pro_until > now();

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
