-- Keeps a record each time a buyer ticks "no refunds" and goes to pay.
-- Rows are added only by the create-checkout and buy-template functions.
-- Nobody can add, read, change or delete them from the website.
create table if not exists public.refund_agreements (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users(id) on delete set null,
  email text,
  product text not null check (product in ('cv_pro', 'template')),
  template_id text,
  wording text not null,
  agreed_at timestamptz not null default now()
);
create index if not exists refund_agreements_agreed_at_idx on public.refund_agreements (agreed_at desc);

alter table public.refund_agreements enable row level security;
revoke all on public.refund_agreements from public, anon, authenticated, service_role;
grant select, insert on public.refund_agreements to service_role;

-- Team Portal list: same people who can open "Subscriptions & Sales".
create or replace function public.admin_refund_agreements()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.admin_users
    where user_id = auth.uid()
      and (role = 'super_admin'
           or (permissions is null and role = 'admin')
           or 'sales' = any(permissions))
  ) then
    raise exception 'Not authorised';
  end if;

  return coalesce((
    select jsonb_agg(to_jsonb(a) order by a.agreed_at desc)
    from (
      select email, product, template_id, wording, agreed_at
      from public.refund_agreements
      order by agreed_at desc
      limit 500
    ) a
  ), '[]'::jsonb);
end $$;

revoke all on function public.admin_refund_agreements() from public, anon;
grant execute on function public.admin_refund_agreements() to authenticated;
