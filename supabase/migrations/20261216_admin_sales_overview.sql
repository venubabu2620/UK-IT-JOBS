-- Admin "Subscriptions & Sales" page.
-- One function that only admins can use. It returns CV Pro subscribers,
-- CV template sales and free-check totals, with each buyer's email.
-- Paste into Supabase -> SQL Editor -> Run (safe to run again).

create or replace function public.admin_sales_overview()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  if not exists (
    select 1 from public.admin_users
    where user_id = auth.uid() and role in ('admin', 'super_admin')
  ) then
    raise exception 'Not authorised';
  end if;

  select jsonb_build_object(
    'subscribers', coalesce((
      select jsonb_agg(jsonb_build_object(
               'email', u.email,
               'status', p.pro_status,
               'pro_until', p.pro_until,
               'active', p.pro_status in ('active', 'trialing') and p.pro_until > now()
             ) order by p.pro_until desc nulls last)
      from public.cv_plans p
      join auth.users u on u.id = p.user_id
      where p.pro_status is not null
    ), '[]'::jsonb),
    'template_sales', coalesce((
      select jsonb_agg(s order by s->>'created_at' desc)
      from (
        select jsonb_build_object(
                 'email', u.email,
                 'template_id', t.template_id,
                 'amount_pence', t.amount_pence,
                 'created_at', t.created_at
               ) as s
        from public.cv_template_purchases t
        join auth.users u on u.id = t.user_id
        order by t.created_at desc
        limit 500
      ) x
    ), '[]'::jsonb),
    'template_sales_count', (select count(*) from public.cv_template_purchases),
    'template_sales_pence', (select coalesce(sum(amount_pence), 0) from public.cv_template_purchases),
    'free_checks_used', (select coalesce(sum(free_checks_used), 0) from public.cv_plans),
    'free_check_users', (select count(*) from public.cv_plans where free_checks_used > 0)
  ) into result;

  return result;
end $$;

revoke all on function public.admin_sales_overview() from public, anon;
grant execute on function public.admin_sales_overview() to authenticated;
