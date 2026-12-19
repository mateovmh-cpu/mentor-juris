-- Mentor Juris : table des données des étudiants et ses règles de protection.
-- Déjà en place en production : à relancer seulement si supabase/controle.sql affiche PROBLÈME, ou pour une nouvelle base.
-- Définition reconstituée à partir de ce que l'app utilise.
create table if not exists public.user_kv (
  user_id    uuid        not null references auth.users(id) on delete cascade,
  k          text        not null,
  v          jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, k)
);
alter table public.user_kv enable row level security;

-- Retire toutes les règles existantes, puis n'en garde qu'une : chacun chez soi.
do $$ declare p record; begin
  for p in select policyname from pg_policies where schemaname = 'public' and tablename = 'user_kv' loop
    execute format('drop policy %I on public.user_kv', p.policyname);
  end loop;
end $$;
create policy "user_kv_chacun_chez_soi" on public.user_kv
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.user_kv from anon;
grant select, insert, update, delete on public.user_kv to authenticated;
