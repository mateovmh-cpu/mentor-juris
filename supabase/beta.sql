-- Mentor Juris, bêta : limites côté serveur, plafond d'API et événements.
-- À lancer une fois dans Supabase > SQL Editor. Idempotent : peut être relancé sans risque.

-- 1. Compteurs et cache du coach. Aucune policy : seul le serveur (clé service) y accède.
create table if not exists public.beta_usage (
  user_id    uuid        not null references auth.users(id) on delete cascade,
  day        text        not null,            -- AAAA-MM-JJ (heure de Paris), ou '-' pour « une fois »
  kind       text        not null,            -- 'task', 'quiz', 'ask', 'course'
  ref        text        not null default '', -- nom du cours, ou ''
  n          int         not null default 0,
  payload    jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, day, kind, ref)
);
alter table public.beta_usage enable row level security;

-- 2. Dépense d'API par mois (plafond : 10 $, variable BETA_BUDGET_USD sur Vercel pour le changer).
create table if not exists public.beta_spend (
  month text primary key,                     -- AAAA-MM
  usd   numeric not null default 0
);
alter table public.beta_spend enable row level security;

create or replace function public.add_spend(m text, amount numeric)
returns numeric language sql security definer set search_path = public as $$
  insert into beta_spend (month, usd) values (m, amount)
  on conflict (month) do update set usd = beta_spend.usd + excluded.usd
  returning usd;
$$;
revoke all on function public.add_spend(text, numeric) from public, anon, authenticated;

-- 3. Événements d'usage. Chaque compte peut écrire les siens, personne ne peut les relire depuis l'app.
create table if not exists public.events (
  id         bigint generated always as identity primary key,
  user_id    uuid        not null default auth.uid() references auth.users(id) on delete cascade,
  name       text        not null check (name in ('app_open','course_pasted','quiz_done','task_viewed','task_done','task_understood','price_answer')),
  value      text        check (value is null or char_length(value) <= 64),
  created_at timestamptz not null default now()
);
alter table public.events enable row level security;
drop policy if exists "events_insert_own" on public.events;
create policy "events_insert_own" on public.events
  for insert to authenticated with check (user_id = auth.uid());
create index if not exists events_name_time on public.events (name, created_at);

-- Lecture (dans le SQL Editor), par exemple les réponses au tarif :
-- select value, count(*) from events where name = 'price_answer' group by value;
