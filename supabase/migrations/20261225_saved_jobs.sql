-- Saved jobs, kept in each person's account so they show on every device.
-- Each person can see, add and remove only their own.
-- A copy of the job is kept because jobs are deleted from the jobs table when they close.
create table if not exists public.saved_jobs (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  job_key text not null check (octet_length(job_key) between 1 and 2000),
  job jsonb not null check (jsonb_typeof(job) = 'object' and octet_length(job::text) <= 20000),
  saved_at timestamptz not null default now(),
  primary key (user_id, job_key)
);

alter table public.saved_jobs enable row level security;
revoke all on public.saved_jobs from public, anon, authenticated;
grant select, insert, delete on public.saved_jobs to authenticated;

drop policy if exists "Own saved jobs: read" on public.saved_jobs;
create policy "Own saved jobs: read" on public.saved_jobs
  for select to authenticated using (user_id = (select auth.uid()));

drop policy if exists "Own saved jobs: add" on public.saved_jobs;
create policy "Own saved jobs: add" on public.saved_jobs
  for insert to authenticated with check (user_id = (select auth.uid()));

drop policy if exists "Own saved jobs: remove" on public.saved_jobs;
create policy "Own saved jobs: remove" on public.saved_jobs
  for delete to authenticated using (user_id = (select auth.uid()));
