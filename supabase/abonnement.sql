-- Mentor Juris : état d'abonnement (paiement Whop). PROPOSITION, pas encore lancée.
-- À lancer une fois dans Supabase > SQL Editor. Idempotent : peut être relancé sans risque.
-- Aucune donnée de paiement n'est gardée : ni montant, ni carte, ni e-mail. Seulement les identifiants Whop.

-- 1. Un abonnement par compte. Chaque compte peut lire le sien, personne ne peut l'écrire depuis l'app.
create table if not exists public.subscriptions (
  user_id            uuid        primary key references auth.users(id) on delete cascade,
  status             text        not null default 'active' check (status in ('active', 'inactive')),
  plan_id            text,       -- identifiant du plan Whop (plan_...)
  membership_id      text,       -- identifiant de l'abonnement Whop (mem_...)
  last_payment_id    text,       -- identifiant du dernier paiement Whop (pay_...)
  updated_at         timestamptz not null default now()
);
alter table public.subscriptions enable row level security;
drop policy if exists "subscriptions_select_own" on public.subscriptions;
create policy "subscriptions_select_own" on public.subscriptions
  for select to authenticated using (user_id = auth.uid());
-- Pas de policy insert/update/delete : seul le webhook (clé service, fonction ci-dessous) écrit.

-- 2. Webhooks déjà traités (Whop peut envoyer deux fois le même). Aucune policy : serveur seulement.
create table if not exists public.whop_webhooks (
  id          text        primary key,      -- en-tête webhook-id
  received_at timestamptz not null default now()
);
alter table public.whop_webhooks enable row level security;

-- 3. Événements : ajoute checkout_started et paid à la liste autorisée.
alter table public.events drop constraint if exists events_name_check;
alter table public.events add constraint events_name_check check (name in (
  'app_open','course_pasted','quiz_done','task_viewed','task_done','task_understood','price_answer',
  'checkout_started','paid'
));

-- 4. Appelée par api/whop-webhook.js après vérification de la signature.
-- Renvoie 'ok', 'duplicate' (déjà traité) ou 'no_user' (aucun compte avec cet e-mail).
create or replace function public.whop_payment_succeeded(
  p_webhook_id text, p_email text, p_payment_id text, p_membership_id text, p_plan_id text
) returns text language plpgsql security definer set search_path = public as $$
declare uid uuid;
begin
  insert into whop_webhooks (id) values (p_webhook_id) on conflict do nothing;
  if not found then return 'duplicate'; end if;
  select id into uid from auth.users where lower(email) = lower(trim(p_email)) limit 1;
  if uid is null then return 'no_user'; end if;
  insert into subscriptions (user_id, status, plan_id, membership_id, last_payment_id, updated_at)
  values (uid, 'active', p_plan_id, p_membership_id, p_payment_id, now())
  on conflict (user_id) do update set status = 'active', plan_id = excluded.plan_id,
    membership_id = excluded.membership_id, last_payment_id = excluded.last_payment_id, updated_at = now();
  insert into events (user_id, name, value) values (uid, 'paid', null);
  return 'ok';
end $$;
revoke all on function public.whop_payment_succeeded(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.whop_payment_succeeded(text, text, text, text, text) to service_role;

-- Lecture (dans le SQL Editor) :
-- select count(*) from subscriptions where status = 'active';
-- select name, count(*) from events where name in ('checkout_started','paid') group by name;
