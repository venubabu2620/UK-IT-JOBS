-- 1. Changing someone's role gives them the normal access of the new role.
--    Before, special "Edit access" ticks from the old role stayed.
create or replace function public.admin_add_by_email(p_email text, p_role text)
returns text
language plpgsql
security definer
set search_path to 'public', 'auth'
as $function$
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
    update public.admin_users
       set permissions = case when role = p_role then permissions end,
           role = p_role,
           email = v_email
     where user_id = v_user_id;
    return 'updated';
  end if;

  insert into public.admin_users (user_id, email, role) values (v_user_id, v_email, p_role);
  return 'added';
end;
$function$;

-- 2. When the team corrects the title or company of a job from the hourly update, remember
--    the first ones, so the update knows it is the same job and does not add it again.
alter table public.jobs add column if not exists first_title text;
alter table public.jobs add column if not exists first_company text;

create or replace function public.keep_first_title()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  if not old.added_by_team and old.first_title is null
     and (new.title, new.company) is distinct from (old.title, old.company) then
    new.first_title := old.title;
    new.first_company := old.company;
  end if;
  return new;
end;
$function$;

drop trigger if exists keep_first_title on public.jobs;
create trigger keep_first_title before update on public.jobs
  for each row execute function public.keep_first_title();

-- Deleting such a job blocks the first title and company, because those are what comes back.
create or replace function public.delete_and_block_job(p_job_id text, p_whole_company boolean default false)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_title text;
  v_company text;
  v_ids text[];
begin
  if not public.can_delete_jobs() then
    raise exception 'You are not allowed to delete jobs';
  end if;

  select coalesce(first_title, title, ''), coalesce(first_company, company, '') into v_title, v_company
  from public.jobs where id::text = p_job_id;
  if not found then
    raise exception 'This job is already deleted';
  end if;
  if p_whole_company and btrim(v_company) = '' then
    raise exception 'This job has no company name to block';
  end if;

  insert into public.blocked_jobs (company, title)
  select v_company, case when p_whole_company then null else v_title end
  where not exists (
    select 1 from public.blocked_jobs b
    where public.company_key(b.company) = public.company_key(v_company)
      and (b.title is null
           or (not p_whole_company and lower(btrim(b.title)) = lower(btrim(v_title))))
  );

  with gone as (
    delete from public.jobs j
    where j.id::text = p_job_id
       or (p_whole_company and not coalesce(j.added_by_team, false)
           and public.company_key(coalesce(j.first_company, j.company)) = public.company_key(v_company))
    returning j.id::text as id
  )
  select array_agg(id) into v_ids from gone;

  update public.job_reports set done_at = now()
  where job_id = any(v_ids) and done_at is null;

  return cardinality(v_ids);
end $function$;
