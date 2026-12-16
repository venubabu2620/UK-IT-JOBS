-- Plan 2: CV templates, £3.99 each. One row per template a user has bought.
-- Run once in Supabase: SQL Editor > New query > paste > Run.

create table if not exists public.cv_template_purchases (
  user_id           uuid not null references auth.users (id) on delete cascade,
  template_id       text not null,
  stripe_session_id text unique,
  amount_pence      integer,
  created_at        timestamptz not null default now(),
  primary key (user_id, template_id)
);

alter table public.cv_template_purchases enable row level security;

-- Signed-in users can see which templates they own. Only the Stripe webhook
-- (service role) can add rows, so nobody can "buy" from the browser.
drop policy if exists "Users read own template purchases" on public.cv_template_purchases;
create policy "Users read own template purchases" on public.cv_template_purchases
  for select to authenticated using (auth.uid() = user_id);
