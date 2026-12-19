-- Mentor Juris : limites qui tiennent même si beaucoup de demandes arrivent en même temps.
-- À lancer une fois dans Supabase > SQL Editor, après beta.sql. Peut être relancé sans risque.
-- Seul le serveur (clé service) peut appeler ces fonctions.

-- 1. Ajoute « pas » au compteur d'un compte et renvoie le total, ou null si le plafond serait dépassé.
create or replace function public.prend(uid uuid, d text, k text, r text, pas int, plafond int)
returns int language sql security definer set search_path = public as $$
  insert into beta_usage (user_id, day, kind, ref, n)
  select uid, d, k, r, greatest(pas, 0) where pas <= plafond
  on conflict (user_id, day, kind, ref) do update
    set n = greatest(beta_usage.n + pas, 0), updated_at = now()
    where pas < 0 or beta_usage.n + pas <= plafond
  returning n;
$$;

-- 2. Réserve une dépense d'API avant l'appel, ou renvoie null si le plafond du mois serait dépassé.
create or replace function public.reserve_spend(m text, amount numeric, plafond numeric)
returns numeric language sql security definer set search_path = public as $$
  insert into beta_spend (month, usd) select m, amount where amount <= plafond
  on conflict (month) do update set usd = beta_spend.usd + excluded.usd
    where beta_spend.usd + excluded.usd <= plafond
  returning usd;
$$;

-- 3. Compteurs communs à tous : comptes d'essai créés par jour.
create table if not exists public.beta_compteurs (
  day  text not null,
  kind text not null,
  n    int  not null default 0,
  primary key (day, kind)
);
alter table public.beta_compteurs enable row level security;
create or replace function public.prend_commun(d text, k text, plafond int)
returns int language sql security definer set search_path = public as $$
  insert into beta_compteurs (day, kind, n) select d, k, 1 where plafond >= 1
  on conflict (day, kind) do update set n = beta_compteurs.n + 1 where beta_compteurs.n < plafond
  returning n;
$$;

revoke all on function public.prend(uuid, text, text, text, int, int) from public, anon, authenticated;
revoke all on function public.reserve_spend(text, numeric, numeric) from public, anon, authenticated;
revoke all on function public.prend_commun(text, text, int) from public, anon, authenticated;
grant execute on function public.prend(uuid, text, text, text, int, int) to service_role;
grant execute on function public.reserve_spend(text, numeric, numeric) to service_role;
grant execute on function public.prend_commun(text, text, int) to service_role;
notify pgrst, 'reload schema';

-- Contrôle : doit afficher 3 lignes.
select proname as fonction_installee from pg_proc where proname in ('prend', 'reserve_spend', 'prend_commun') order by 1;
