-- Stops a script (or a shared/compromised Pro account) from calling the AI CV
-- check back to back and running up the OpenAI bill. Free checks were already
-- capped at 3; this adds a short wait between any two checks, free or Pro.
-- Paste into Supabase -> SQL Editor -> Run (safe to run again).

alter table public.cv_plans add column if not exists last_check_at timestamptz;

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

  if row.last_check_at is not null and row.last_check_at > now() - interval '20 seconds' then
    return jsonb_build_object('allowed', false, 'reason', 'rate_limited');
  end if;

  pro := row.pro_status in ('active', 'trialing') and row.pro_until is not null
    and row.pro_until + (case when row.pro_cancelling then interval '0' else interval '1 day' end) > now();

  if pro then
    update public.cv_plans set last_check_at = now() where user_id = uid;
    return jsonb_build_object('allowed', true, 'is_pro', true,
      'free_checks_used', row.free_checks_used, 'free_checks_limit', public.cv_free_check_limit());
  end if;

  if row.free_checks_used < public.cv_free_check_limit() then
    update public.cv_plans set free_checks_used = free_checks_used + 1, last_check_at = now(), updated_at = now()
      where user_id = uid returning * into row;
    return jsonb_build_object('allowed', true, 'is_pro', false,
      'free_checks_used', row.free_checks_used, 'free_checks_limit', public.cv_free_check_limit());
  end if;

  return jsonb_build_object('allowed', false, 'is_pro', false, 'reason', 'limit_reached',
    'free_checks_used', row.free_checks_used, 'free_checks_limit', public.cv_free_check_limit());
end $$;

revoke all on function public.use_cv_check() from public, anon;
grant execute on function public.use_cv_check() to authenticated;
