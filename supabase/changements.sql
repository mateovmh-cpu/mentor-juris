-- Mentor Juris : autorise tous les événements que l'app envoie (coach, séance, examen).
-- À lancer une fois dans Supabase > SQL Editor. Peut être relancé sans risque.
alter table public.events drop constraint if exists events_name_check;
alter table public.events add constraint events_name_check check (name in (
  'app_open','course_pasted','quiz_done','task_viewed','task_done','task_understood','price_answer',
  'checkout_started','paid',
  'jp_answer','jp_start','part_pin','partie_feuille','reprise','sdj_block','sdj_minutes','sdj_skip','seance_start',
  'changement_demande','changement_applique','changement_annule','minimum_fait','minimum_ignore',
  'coach_message','examen_debut','examen_rendu','examen_corrige'
));
