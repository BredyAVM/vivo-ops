-- A published audience can be narrowed to remove repeats without moving
-- the original eligibility date or bringing in newly eligible clients.
do $migration$
declare
  definition text := pg_get_functiondef('public.crm_revise_play_audience_v1(bigint,jsonb,boolean,text,text)'::regprocedure);
  original text := 'candidates := app_private.crm_revision_candidates_v1(p_play_id,rules);';
begin
  if strpos(definition,original)=0 then raise exception 'Unexpected audience revision function'; end if;
  execute replace(definition,original,$body$
  if p_rules->>'_previous_list_only'='true' then
    if p_rules->>'offer_rest_mode' is distinct from 'previous_list' then
      raise exception 'Selecciona una lista publicada para ajustar el corte.' using errcode='22023';
    end if;
    rules := play_row.rules_snapshot || jsonb_build_object(
      'offer_rest_mode','previous_list','offer_rest_list_id',(p_rules->>'offer_rest_list_id')::bigint,
      'offer_rest_days',null,'offer_rest_from','','offer_rest_to','');
    perform 1 from app_private.crm_offer_rest_bounds_v1(rules,play_row.starts_at);
    select coalesce(jsonb_agg(jsonb_build_object('client_id',m.client_id) order by m.client_id),'[]'::jsonb)
      into candidates from public.crm_play_members m
      where m.play_id=p_play_id and m.workflow_status<>'removed'
        and not app_private.crm_had_excluded_offer_v1(m.client_id,play_row.starts_at,rules);
  else
    rules := rules - '_previous_list_only';
    candidates := app_private.crm_revision_candidates_v1(p_play_id,rules);
  end if;
  $body$);
end;
$migration$;
