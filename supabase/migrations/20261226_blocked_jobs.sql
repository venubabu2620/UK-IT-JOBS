-- Jobs and companies the team blocked. The hourly job update (sync.py) skips them.
-- Safe to run again.
create table if not exists public.blocked_jobs (
  id bigint generated always as identity primary key,
  company text not null,
  title text,                       -- empty = the whole company is blocked
  created_at timestamptz not null default now()
);

-- Same name rules as normalise_company in sync.py: "Capital One (Europe) PLC" = "capital one".
create or replace function public.company_key(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    nullif(btrim(regexp_replace(
      regexp_replace(
        regexp_replace(
          regexp_replace(replace(lower(coalesce(p_name, '')), '&', ' and '), '\(.*?\)', ' ', 'g'),
          '[^a-z0-9 ]', ' ', 'g'),
        '\y(limited|ltd|plc|llp|uk|inc|group|holdings|the|co|company|corporation|corp|services|t a)\y', ' ', 'g'),
      '\s+', ' ', 'g')), ''),
    btrim(regexp_replace(lower(coalesce(p_name, '')), '\s+', ' ', 'g')));
$$;

-- Team members who are allowed to delete jobs.
create or replace function public.can_delete_jobs()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.admin_users
    where user_id = auth.uid()
      and (role = 'super_admin'
           or (permissions is null and role = 'admin')
           or 'delete_jobs' = any(permissions))
  );
$$;
revoke all on function public.can_delete_jobs() from public, anon;
grant execute on function public.can_delete_jobs() to authenticated;

-- They can see the list and undo a block. New blocks come only from delete_and_block_job.
alter table public.blocked_jobs enable row level security;
revoke all on public.blocked_jobs from public, anon, authenticated;
grant select, delete on public.blocked_jobs to authenticated;
grant select on public.blocked_jobs to service_role;

drop policy if exists "Team: read blocks" on public.blocked_jobs;
create policy "Team: read blocks" on public.blocked_jobs
  for select to authenticated using ((select public.can_delete_jobs()));

drop policy if exists "Team: undo blocks" on public.blocked_jobs;
create policy "Team: undo blocks" on public.blocked_jobs
  for delete to authenticated using ((select public.can_delete_jobs()));

-- Deletes a job so it stays deleted. With p_whole_company it also blocks the company and
-- deletes its other jobs, except those the team added by hand. Returns how many were deleted.
create or replace function public.delete_and_block_job(p_job_id text, p_whole_company boolean default false)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_title text;
  v_company text;
  v_ids text[];
begin
  if not public.can_delete_jobs() then
    raise exception 'You are not allowed to delete jobs';
  end if;

  select coalesce(title, ''), coalesce(company, '') into v_title, v_company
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
           and public.company_key(j.company) = public.company_key(v_company))
    returning j.id::text as id
  )
  select array_agg(id) into v_ids from gone;

  -- Reports about these jobs are now dealt with.
  update public.job_reports set done_at = now()
  where job_id = any(v_ids) and done_at is null;

  return cardinality(v_ids);
end $$;
revoke all on function public.delete_and_block_job(text, boolean) from public, anon;
grant execute on function public.delete_and_block_job(text, boolean) to authenticated;
