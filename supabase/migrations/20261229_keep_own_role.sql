-- Paste into Supabase -> SQL Editor -> Run (safe to run again).
-- A Super Admin can no longer change their own role by mistake and lock themselves out.
-- Everything else in this function is the same as before.
CREATE OR REPLACE FUNCTION public.admin_add_by_email(p_email text, p_role text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
declare
  v_user_id uuid;
  v_email text := lower(trim(p_email));
begin
  if not exists (
    select 1 from public.admin_users
    where user_id = auth.uid() and role = 'super_admin'
  ) then
    raise exception 'Not authorised';
  end if;

  if p_role not in ('admin', 'editor', 'super_admin') then
    raise exception 'Unknown role: %', p_role;
  end if;

  select id into v_user_id from auth.users where lower(email) = v_email limit 1;

  if v_user_id is null then
    return 'no_account';
  end if;

  -- A Super Admin cannot take away their own role by mistake and lock themselves out.
  if v_user_id = auth.uid() and p_role <> 'super_admin' then
    return 'own_role';
  end if;

  if exists (select 1 from public.admin_users where user_id = v_user_id) then
    update public.admin_users set role = p_role, email = v_email where user_id = v_user_id;
    return 'updated';
  end if;

  insert into public.admin_users (user_id, email, role) values (v_user_id, v_email, p_role);
  return 'added';
end;
$function$;
