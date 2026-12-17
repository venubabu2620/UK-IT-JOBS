-- Lets a Super Admin add (or change) an admin by Google email in the admin page.
-- The person must have signed in to the website once, so they exist in auth.users.
-- Paste into Supabase -> SQL Editor -> Run (safe to run again).

create or replace function public.admin_add_by_email(p_email text, p_role text)
returns text
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_user_id uuid;
  v_email text := lower(trim(p_email));
begin
  -- Only a Super Admin may use this.
  if not exists (
    select 1 from public.admin_users
    where user_id = auth.uid() and role = 'super_admin'
  ) then
    raise exception 'Not authorised';
  end if;

  if p_role not in ('admin', 'editor', 'super_admin') then
    raise exception 'Unknown role: %', p_role;
  end if;

  select id into v_user_id
  from auth.users
  where lower(email) = v_email
  limit 1;

  if v_user_id is null then
    return 'no_account';
  end if;

  if exists (select 1 from public.admin_users where user_id = v_user_id) then
    update public.admin_users set role = p_role, email = v_email where user_id = v_user_id;
    return 'updated';
  end if;

  insert into public.admin_users (user_id, email, role) values (v_user_id, v_email, p_role);
  return 'added';
end;
$$;

revoke all on function public.admin_add_by_email(text, text) from public, anon;
grant execute on function public.admin_add_by_email(text, text) to authenticated;
