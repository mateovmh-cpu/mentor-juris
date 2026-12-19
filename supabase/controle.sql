-- Mentor Juris : vérifie qu'un étudiant ne peut ni voir ni modifier les données d'un autre.
-- À lancer dans Supabase > SQL Editor. Ne change rien : chaque essai d'écriture est annulé aussitôt.
-- Résultat : un tableau. Chaque ligne doit finir par OK.
drop table if exists ctl;
create temp table ctl (n serial, controle text, resultat text);

-- 1. Protection active sur toutes les tables.
insert into ctl (controle, resultat)
select 'Protection active : ' || c.relname, case when c.relrowsecurity then 'OK' else 'PROBLÈME' end
from pg_class c join pg_namespace s on s.oid = c.relnamespace
where s.nspname = 'public' and c.relkind = 'r' order by c.relname;

-- 2. Règles de la table des étudiants : chacune doit comparer le compte connecté au propriétaire.
insert into ctl (controle, resultat)
select 'Règle ' || policyname || ' (' || cmd || ')',
  case when (qual is null or (qual ~ 'auth\.uid\(\)' and qual ~ 'user_id'))
        and (with_check is null or (with_check ~ 'auth\.uid\(\)' and with_check ~ 'user_id'))
        and coalesce(qual, with_check) is not null
  then 'OK' else 'PROBLÈME' end || ' · ' || coalesce(qual, with_check, 'sans condition')
from pg_policies where schemaname = 'public' and tablename = 'user_kv' order by cmd;

-- 3. Essai réel : on se met à la place d'un étudiant et on vise les données d'un autre.
do $$
declare
  a uuid; b uuid; vus int := 0; siens int := 0; modif int := 0; suppr int := 0; ajout boolean := false;
begin
  select user_id into a from public.user_kv order by user_id limit 1;
  select user_id into b from public.user_kv where user_id <> a limit 1;
  if a is null or b is null then
    insert into ctl (controle, resultat) values ('Essai entre deux comptes', 'À REFAIRE · il faut deux comptes qui ont ouvert l''app');
    return;
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', a::text, true);
  set local role authenticated;
  select count(*) into siens from public.user_kv where user_id = a;
  select count(*) into vus from public.user_kv where user_id <> a;
  begin
    update public.user_kv set updated_at = updated_at where user_id = b;
    get diagnostics modif = row_count;
    raise exception 'annule';
  exception when others then null; end;
  begin
    delete from public.user_kv where user_id = b;
    get diagnostics suppr = row_count;
    raise exception 'annule';
  exception when others then null; end;
  begin
    insert into public.user_kv (user_id, k, v, updated_at) values (b, 'controle', '1', now());
    ajout := true;
    raise exception 'annule';
  exception when others then null; end;
  reset role;
  insert into ctl (controle, resultat) values
    ('Un étudiant voit ses propres données', case when siens > 0 then 'OK' else 'PROBLÈME' end),
    ('Il ne voit pas celles des autres', case when vus = 0 then 'OK' else 'PROBLÈME' end),
    ('Il ne peut pas les modifier', case when modif = 0 then 'OK' else 'PROBLÈME' end),
    ('Il ne peut pas les supprimer', case when suppr = 0 then 'OK' else 'PROBLÈME' end),
    ('Il ne peut rien écrire chez un autre', case when ajout then 'PROBLÈME' else 'OK' end);
end $$;

select controle, resultat from ctl order by n;
