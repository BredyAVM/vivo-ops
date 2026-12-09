-- A list is selected by ID. This keeps LC and Retorno distinct even when they
-- share a series_key. Times are evaluated in the campaign's business timezone.
do $migration$
declare
  definition text;
begin
  definition := pg_get_functiondef('app_private.crm_offer_rest_bounds_v1(jsonb,timestamptz)'::regprocedure);
  if strpos(definition,'if mode=''none'' then return; end if;')=0 then raise exception 'Unexpected rest window definition'; end if;
  execute replace(definition,'if mode=''none'' then return; end if;', $body$
  if mode='previous_list' then
    if not exists (
      select 1 from public.crm_plays prior where prior.id = (p_rules->>'offer_rest_list_id')::bigint
        and prior.activated_at is not null
        and date_trunc('month', prior.starts_at at time zone 'America/Caracas') =
          date_trunc('month', p_starts_at at time zone 'America/Caracas') - interval '1 month'
    ) then raise exception 'Selecciona una lista publicada correspondiente al mes anterior.' using errcode='22023'; end if;
    return;
  end if;
  if mode='none' then return; end if;$body$);
  definition := pg_get_functiondef('app_private.crm_revision_candidates_v1(bigint,jsonb)'::regprocedure);
  if strpos(definition,'crm_had_excluded_offer_v1(metric.client_id,play_row.starts_at,play_row.rules_snapshot)')=0 then raise exception 'Unexpected revision candidate filter'; end if;
  execute replace(definition,'crm_had_excluded_offer_v1(metric.client_id,play_row.starts_at,play_row.rules_snapshot)',
    'crm_had_excluded_offer_v1(metric.client_id,play_row.starts_at,rules)');
  -- Audience edits change only the eligibility fields. Preserve coupon economics
  -- and other definition data absent from the eligibility form.
  definition := pg_get_functiondef('public.crm_revise_play_audience_v1(bigint,jsonb,boolean,text,text)'::regprocedure);
  if strpos(definition,'rules := p_rules ||')=0 then raise exception 'Unexpected revision merge'; end if;
  execute replace(definition,'rules := p_rules ||','rules := play_row.rules_snapshot || p_rules ||');
end;
$migration$;

create or replace function app_private.crm_had_excluded_offer_v1(p_client_id bigint,p_starts_at timestamptz,p_rules jsonb)
returns boolean language sql stable set search_path='' as $function$
  select case when p_rules->>'offer_rest_mode'='previous_list' then exists (
    select 1 from public.crm_play_members m join public.crm_plays p on p.id=m.play_id
    where m.client_id=p_client_id and p.id=(p_rules->>'offer_rest_list_id')::bigint
      and p.activated_at is not null
      and date_trunc('month', p.starts_at at time zone 'America/Caracas') =
        date_trunc('month', p_starts_at at time zone 'America/Caracas') - interval '1 month'
      and (m.workflow_status<>'removed' or m.workflow_closed_at >= p.activated_at)
  ) else exists (
    select 1 from app_private.crm_offer_rest_bounds_v1(p_rules,p_starts_at) w
    join public.crm_play_members m on m.client_id=p_client_id
      and m.play_launched_at>=w.from_at and m.play_launched_at<w.to_at
  ) end;
$function$;

-- Copies initially retain the source dates. Keep the valid prior reference
-- while cloning, then move it forward when the new draft moves to the next month.
create or replace function app_private.crm_roll_previous_list_on_copy_v1()
returns trigger language plpgsql set search_path='' as $function$
begin
  if new.status='draft' and new.copied_from_play_id is not null
    and new.rules_snapshot->>'offer_rest_mode'='previous_list'
    and new.rules_snapshot->>'offer_rest_list_id' is not distinct from old.rules_snapshot->>'offer_rest_list_id'
    and new.starts_at is distinct from old.starts_at
    and exists(select 1 from public.crm_plays p where p.id=new.copied_from_play_id and p.activated_at is not null
      and date_trunc('month',p.starts_at at time zone 'America/Caracas') =
        date_trunc('month',new.starts_at at time zone 'America/Caracas')-interval '1 month')
  then
    new.rules_snapshot := jsonb_set(new.rules_snapshot,'{offer_rest_list_id}',to_jsonb(new.copied_from_play_id));
  end if;
  return new;
end;
$function$;
create trigger crm_copy_roll_previous_list before update of starts_at on public.crm_plays
  for each row execute function app_private.crm_roll_previous_list_on_copy_v1();
