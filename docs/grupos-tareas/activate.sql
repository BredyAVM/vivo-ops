-- B6 LOCAL candidate after review.sql and handoff.sql. Install disabled.
-- No campaign backfill. Requires bridge, privacy, benefits and benefits-guards
-- before enabling. Roll back the whole transaction on a failed preflight.
begin;
set local lock_timeout='2s';
create table app_private.crm_b6_switch_v1(
 id boolean primary key check(id),enabled boolean not null default false);
insert into app_private.crm_b6_switch_v1(id) values(true);
alter table app_private.crm_b6_batch_v1 add column allow_follow boolean;
create table app_private.crm_b6_play_v1(
 play_id bigint primary key references public.crm_plays(id),
 draft uuid not null references app_private.crm_b6_batch_v1,
 group_key text not null,brand text not null check(brand in ('vivo','muerdeme')),
 kind text not null check(kind in ('contact','benefit')),unique(draft,group_key));
-- A one-use insert capability. An authenticated caller cannot forge a custom
-- GUC to obtain the exception for a greeting, even through another definer.
create table app_private.crm_b6_permit_v1(
 series_key text primary key,tx bigint not null default txid_current());
alter table app_private.crm_b6_switch_v1 enable row level security;
alter table app_private.crm_b6_play_v1 enable row level security;
alter table app_private.crm_b6_permit_v1 enable row level security;
revoke all on app_private.crm_b6_switch_v1,app_private.crm_b6_play_v1,app_private.crm_b6_permit_v1
 from public,anon,authenticated,service_role;

-- Old CRM requires a real FK. Never invent a gift as a placeholder. Keep the
-- same non-null invariant for every other row. NOT VALID avoids a table scan
-- here, but these metadata changes still require an exclusive DDL lock.
do $$begin
 if not exists(select from pg_attribute where attrelid='public.crm_plays'::regclass
     and attname='gift_product_id' and attnotnull and not attisdropped)
 then raise exception 'Verificar ancla de producto antes de B6'; end if;
end$$;
alter table public.crm_plays
 add constraint crm_b6_gift_anchor_v1 check (
   (gift_product_id is null) = (rules_snapshot @> '{"b6":true,"b6_contact_only":true}'::jsonb
     or rules_snapshot @> '{"b6":true,"b6_scoped":true,"b6_contact_only":false}'::jsonb)
 ) not valid,
 alter column gift_product_id drop not null;
create function app_private.crm_b6_marker_v1() returns trigger
language plpgsql security definer set search_path='' as $marker$
begin
 if tg_op='UPDATE' then
   if (old.rules_snapshot->'b6',old.rules_snapshot->'b6_brand',old.rules_snapshot->'b6_contact_only',old.rules_snapshot->'b6_scoped')
     is distinct from (new.rules_snapshot->'b6',new.rules_snapshot->'b6_brand',new.rules_snapshot->'b6_contact_only',new.rules_snapshot->'b6_scoped')
   then raise exception 'No se puede reasignar una modalidad' using errcode='42501';end if;
 elsif new.rules_snapshot ?| array['b6','b6_brand','b6_contact_only','b6_scoped'] then
   delete from app_private.crm_b6_permit_v1 where series_key=new.series_key and tx=txid_current();
   if not found then raise exception 'Se requiere distribución autorizada' using errcode='42501';end if;
 end if;
 return new;
end $marker$;
revoke all on function app_private.crm_b6_marker_v1() from public,anon,authenticated,service_role;
create trigger crm_b6_marker before insert or update of rules_snapshot on public.crm_plays
 for each row execute function app_private.crm_b6_marker_v1();

-- Insert one native draft per nonempty actionable arm. No experiment identifiers
-- or lists of exclusions are copied to the operational CRM or to a task.
create function app_private.crm_b6_native_v1(p_id uuid,src jsonb,arm jsonb)
returns bigint language plpgsql security invoker set search_path='' as $native$
declare
 def jsonb:=src->'definition'; greeting boolean:=arm->>'kind'='contact';
 anchor jsonb:=arm#>'{benefits,0}'; series text:='b6-'||gen_random_uuid()::text;
 scoped boolean:=arm ?| array['cheque','menuOffer'];
 rules jsonb; pid bigint;
begin
 rules:=((src->'rules_snapshot')-'excluded_client_ids'-'b6_scoped')||jsonb_build_object(
    'b6',true,'b6_brand',def->>'brand','b6_contact_only',greeting);
 if scoped then
   if greeting or arm->'benefits' is distinct from '[]'::jsonb or (arm ? 'cheque' and arm ? 'menuOffer')
     or not exists(select from app_private.crm_b6_batch_v1 b
       join app_private.crm_group_history_v1 h on (h.id,h.version)=(b.draft,b.revision)
       join app_private.crm_group_cuts_v1 c on c.cut_id=h.cut_id
       where b.draft=p_id and c.source=src and exists(select from jsonb_array_elements(h.plan->'groups') g where g=arm))
   then raise exception 'Oferta fuera del reparto.' using errcode='P6101';end if;
   rules:=(rules-'coupon_draft')||jsonb_build_object('b6_scoped',true,'play_type',def->>'kind');
 end if;
 insert into app_private.crm_b6_permit_v1(series_key) values(series);
 insert into public.crm_plays(
   series_key,name,description,rules_snapshot,metric_window,gift_product_id,gift_quantity,
   benefit_selection_mode,purchase_requirement_mode,minimum_order_amount_usd,benefit_recurrence_mode,
   benefit_fulfillment,overlap_policy,benefit_stack_policy,advisor_guidance,greeting_template,
   message_template,evaluation_window_days,starts_at,ends_at,created_by_user_id)
 values(series,def->>'name',null,rules,(src->>'metric_window')::int,
   (anchor->>'productId')::bigint,case when greeting or scoped then 1 else (anchor->>'quantity')::numeric end,
   case when greeting then 'single' else def->>'benefitSelectionMode' end,
   case when greeting then 'none' else def->>'purchaseRequirementMode' end,
   case when not greeting and def->>'purchaseRequirementMode'='minimum_order' then (def->>'minimumOrderAmountUsd')::numeric end,
   'once',case when greeting then 'any' else coalesce(def->>'benefitFulfillment','any') end,
   src->>'overlap_policy',def->>'benefitStackPolicy',
   nullif(btrim(def->>'advisorGuidance'),''),
   case when greeting then arm->>'message' else nullif(btrim(def->>'greetingTemplate'),'') end,
   arm->>'message',(def->>'evaluationWindowDays')::int,(src->>'starts_at')::timestamptz,
   (src->>'ends_at')::timestamptz,auth.uid()) returning id into strict pid;
 insert into app_private.crm_b6_play_v1(play_id,draft,group_key,brand,kind)
 values(pid,p_id,arm->>'id',def->>'brand',arm->>'kind');
 insert into public.crm_play_compatibilities(play_id_low,play_id_high,created_by_user_id)
 select least(pid,cid::bigint),greatest(pid,cid::bigint),auth.uid()
 from jsonb_array_elements_text(src->'compatible_play_ids') ids(cid);
 insert into public.crm_play_benefits(play_id,product_id,quantity,unit_budget_cost_usd,
   unit_benefit_value_usd,unit_advisor_cost_usd,unit_company_cost_usd,sort_order)
 select pid,(b->>'productId')::bigint,(b->>'quantity')::numeric,(b->>'unitCompanyCostUsd')::numeric,
   (b->>'unitBenefitValueUsd')::numeric,(b->>'unitAdvisorCostUsd')::numeric,(b->>'unitCompanyCostUsd')::numeric,pos
 from jsonb_array_elements(arm->'benefits') with ordinality as bs(b,pos);
 perform app_private.crm_b6_validate_offer_v1(pid);
 return pid;
end $native$;
revoke all on function app_private.crm_b6_native_v1(uuid,jsonb,jsonb) from public,anon,authenticated,service_role;

create function app_private.crm_b6_activate_v1(
 p_id uuid,p_version int,p_day date,p_max int,p_follow boolean,p_preview boolean default false)
returns jsonb language plpgsql security definer set search_path='' set timezone='America/Caracas' as $launch$
declare
 h app_private.crm_group_history_v1%rowtype; src jsonb; arm jsonb; until_at timestamptz;
 job record; j record; n int; created int:=0; schedule jsonb; target int; projected numeric:=0;
 stamp timestamptz:=statement_timestamp(); rate numeric; summary jsonb; retry boolean;
begin
 perform from public.profiles p join public.user_roles r on r.user_id=p.id
 where p.id=auth.uid() and p.is_active and r.role='admin' for share of p,r;
 if not found then raise exception 'Se requiere Administración' using errcode='42501';end if;
 -- Serialize publication of overlapping B6 batches, independently of the
 -- per-draft B5 revision lock. OFF waits for the last in-flight publication.
 perform from app_private.crm_b6_switch_v1 where enabled for update;
 if not found or not app_private.crm_b4_on_v1()
   then raise exception 'Distribución desactivada' using errcode='42501';end if;
 perform from app_private.crm_group_switch_v1 where enabled for share;
 if not found then raise exception 'Diseño desactivado' using errcode='42501';end if;
 if to_regprocedure('app_private.crm_b6_member_brand_v1(bigint)') is null or
   to_regprocedure('app_private.crm_b6_validate_offer_v1(bigint)') is null or exists(
     select from (values
       ('app_private.crm_b6_batch_v1'::regclass,'crm_b6_batch_guard'),
       ('public.crm_play_members'::regclass,'crm_b6_member_guard'),
       ('public.crm_plays'::regclass,'crm_b6_marker'),
       ('public.crm_plays'::regclass,'crm_b6_window_guard'),
       ('public.crm_play_benefits'::regclass,'crm_b6_offer_guard'),
       ('public.crm_play_redemptions'::regclass,'crm_b6_reservation_guard')
     ) required(rel,guard) where not exists(select from pg_trigger t
       where t.tgrelid=required.rel and t.tgname=required.guard and t.tgenabled in ('O','A')))
 then raise exception 'Faltan protecciones de activación' using errcode='P6007';end if;
 if p_follow is null or p_preview is null then raise exception 'Revisa el seguimiento' using errcode='P6005';end if;
 perform from app_private.crm_group_history_v1 where id=p_id and version=1 for update;
 select * into h from app_private.crm_group_history_v1 where id=p_id and version=p_version;
 if not found or h.plan is null then raise exception 'Revisa el diseño' using errcode='P6001';end if;
 select source into strict src from app_private.crm_group_cuts_v1 where cut_id=h.cut_id;
 until_at:=app_private.crm_b4_until_v1((src->>'starts_at')::timestamptz,(src->>'ends_at')::timestamptz);
 if p_preview then
   if exists(select from app_private.crm_b6_batch_v1 where draft=p_id)
      then raise exception 'Distribución ya cerrada' using errcode='P6004';end if;
   perform app_private.crm_b6_review_v1(p_id,p_version);
 else
   retry:=not app_private.crm_b6_pin_v1(p_id,p_version,p_day,p_max);
   if retry then
     if not exists(select from app_private.crm_b6_batch_v1 where draft=p_id and allow_follow=p_follow)
       then raise exception 'Cambió el seguimiento del cierre' using errcode='P6004';end if;
     select count(*) into n from app_private.crm_b6_queue_v1(p_id);
     return jsonb_build_object('ok',true,'count',n);
   end if;
   update app_private.crm_b6_batch_v1 set allow_follow=p_follow where draft=p_id;
 end if;
 if p_max is null or p_max not between 1 and 500 or p_day is null or p_day<current_date
    or p_day<(src->>'starts_at')::timestamptz::date or until_at is null
   then raise exception 'Revisa la fecha y el máximo diario' using errcode='P6005';end if;
 -- A daily limit applies to the combined workload of the advisor. Respect
 -- existing B6 commitments with a smaller ceiling. Manual tasks and B4 count
 -- on both brands. A withdrawn task consumes no capacity. Count early work
 -- once, on the day it was performed. No restriction on when the advisor acts.
 -- All B6 batches serialize on the switch above. Recompute after acquiring it.
 with people as materialized (
   select (x->>'advisorId')::uuid owner_id,(a->>'clientId')::bigint cid,
      row_number() over(partition by x->>'advisorId' order by (a->>'clientId')::bigint) pos
   from app_private.crm_group_cuts_v1 c cross join lateral jsonb_array_elements(c.audience) x
   join jsonb_array_elements(h.assignments) a on a->>'clientId'=x->>'clientId'
   join jsonb_array_elements(h.plan->'groups') g on g->>'id'=a->>'groupId'
   where c.cut_id=h.cut_id and g->>'kind' in ('benefit','contact')
 ), owners as (select distinct owner_id from people),
 load as (
   select t.advisor,coalesce(t.completed_day,t.planned) d,count(*) used,min(prev.per_day) ceiling
   from app_private.daily_tasks_v1 t join owners o on o.owner_id=t.advisor
   left join app_private.crm_b4_link_v1 l on l.task=t.id
   left join public.crm_play_members m on m.id=l.member
   left join app_private.crm_b6_play_v1 gp on gp.play_id=m.play_id
   left join app_private.crm_b6_batch_v1 prev on prev.draft=gp.draft
   where t.status in ('open','done') and (t.planned>=p_day or t.completed_day>=p_day)
     and coalesce(t.completed_day,t.planned)>=p_day
   group by 1,2
 ), free as (
   select o.owner_id,p_day+i d,greatest(0,least(p_max,l.ceiling)-coalesce(l.used,0)) available
   from owners o cross join generate_series(0,least(365,until_at::date-p_day,current_date+365-p_day)) i
   left join load l on l.advisor=o.owner_id and l.d=p_day+i
   where (p_day+i)::timestamptz<until_at
 ), slots as (
   select *,sum(available) over(partition by owner_id order by d) through_day from free
 )
 select count(*),coalesce(jsonb_object_agg(p.cid,s.d) filter(where s.d is not null),'{}'::jsonb)
 into n,schedule from people p left join slots s on s.owner_id=p.owner_id
   and p.pos>s.through_day-s.available and p.pos<=s.through_day;
 if (select count(*) from jsonb_object_keys(schedule))<>n or p_day::timestamptz>=until_at
   then raise exception 'La agenda acumulada excede la vigencia operativa' using errcode='P6005';end if;
 -- A reviewed quote is not a redeemable instrument. Never partially publish
 -- a mixed batch or silently substitute a classic product for a special offer.
 if exists(select from jsonb_array_elements(h.plan->'groups') g where g ? 'cheque' or g ? 'menuOffer')
   then raise exception 'Oferta pendiente de integración con el pedido' using errcode='P6107';end if;
 if jsonb_array_length(h.assignments)=0 or coalesce(src#>>'{definition,recurrenceMode}','once')<>'once'
    or nullif(src#>'{rules_snapshot,coupon_draft}','null'::jsonb) is not null
    or nullif(btrim(src#>>'{definition,name}'),'') is null
    or (select count(*) from jsonb_array_elements(h.plan->'groups') g where g->>'kind'='control')>1
    or exists(select from jsonb_array_elements(h.plan->'groups') g where g->>'kind'='control'
      and (g->>'message' is distinct from '' or g->'benefits' is distinct from '[]'::jsonb
        or nullif(g->'coupon','null'::jsonb) is not null))
    or exists(select from jsonb_array_elements(h.plan->'groups') g
      where g->>'kind'<>'control' and (
        nullif(btrim(g->>'message'),'') is null or char_length(g->>'message')>6000
        or jsonb_typeof(g->'benefits') is distinct from 'array'
        or nullif(g->'coupon','null'::jsonb) is not null
        or (g->>'kind'='contact' and (g->'benefits'<>'[]' or char_length(g->>'message')>500
            or g->>'message' ~* '(\{beneficio\}|\[beneficio\])'))
        or (g->>'kind'='benefit' and jsonb_array_length(g->'benefits') not between 1 and 8)))
 then raise exception 'Modalidad pendiente de validación' using errcode='P6006';end if;
 if src#>>'{definition,brand}'='muerdeme' and exists(
   select from jsonb_array_elements(h.plan->'groups') g join jsonb_array_elements(h.assignments) a on a->>'groupId'=g->>'id'
   where g->>'kind'='benefit')
 then raise exception 'Revisar la variante del menú de Muérdeme' using errcode='P6103';end if;
 -- A nonempty all-control assignment needs only the private pin and no CRM writes.
 if p_preview or n=0 then return jsonb_build_object('ok',true,'count',n);end if;

 for arm in select g from jsonb_array_elements(h.plan->'groups') g
   where g->>'kind' in ('contact','benefit') and exists(
     select from jsonb_array_elements(h.assignments) a where a->>'groupId'=g->>'id')
 loop
   perform app_private.crm_b6_native_v1(p_id,src,arm);
 end loop;
 -- One metrics scan for the batch. Preserve approved ownership and assignment;
 -- never invoke the legacy rebuild, which would draw a fresh audience.
 insert into public.crm_play_members(
   play_id,client_id,advisor_id_snapshot,eligible_at,first_purchase_on,last_purchase_on,
   purchase_count,net_revenue_usd,average_ticket_usd,cadence_days,cadence_window,
   last_advisor_id,last_advisor_name_snapshot,last_gift_on,days_since_last_purchase,
   used_pickup,used_delivery,decision_snapshot,eligibility_reasons)
 select m.play_id,q.client,q.advisor,stamp,f.first_purchase_on,f.last_purchase_on,
   f.purchase_count,f.net_revenue_usd,f.average_ticket_usd,f.cadence_days,f.cadence_window_used,
   f.last_advisor_id,f.last_advisor_name_snapshot,f.last_gift_on,f.days_since_last_purchase,
   coalesce(f.used_pickup,false),coalesce(f.used_delivery,false),
   jsonb_build_object('rules',p.rules_snapshot,'generated_at',stamp,'primary_advisor_id',q.advisor),
   array['Cumple los filtros de la jugada al momento del corte']::text[]
 from app_private.crm_b6_queue_v1(p_id) q
 join app_private.crm_b6_play_v1 m on m.draft=p_id and m.group_key=q.group_key
 join public.crm_plays p on p.id=m.play_id
 join public.crm_client_metrics_v1((src->>'metric_window')::integer,stamp) f on f.client_id=q.client
 order by q.client;
 get diagnostics target=row_count;
 if target<>n then raise exception 'Cambió la cobertura de las métricas' using errcode='P6007';end if;
 for j in select * from app_private.crm_b6_play_v1 where draft=p_id order by play_id loop
   summary:=public.crm_refresh_play_preview_summary_v1(j.play_id);
   projected:=projected+(summary->>'projected_cost_max_usd')::numeric;
   if j.kind='benefit' then
     perform public.crm_confirm_play_v1(j.play_id);
   else
     -- The legacy confirm RPC intentionally rejects zero options. Keep it
     -- unchanged. Greeting-only has no products to price or coupon to issue.
     if exists(select from public.crm_play_members m where m.play_id=j.play_id and (
       app_private.crm_play_has_overlap_conflict_v1(j.play_id,m.client_id)
       or app_private.crm_had_excluded_offer_v1(m.client_id,(src->>'starts_at')::timestamptz,src->'rules_snapshot')
       or not app_private.crm_preference_candidate_v1(m.client_id,j.brand,least(m.eligible_at,m.created_at))))
       then raise exception 'Cambió la elegibilidad del saludo' using errcode='P6003';end if;
     rate:=public.get_active_exchange_rate();
     if rate is null or rate<=0 then raise exception 'Falta la tasa activa' using errcode='P6007';end if;
     update public.crm_plays set status='frozen',snapshot_at=stamp,pricing_snapshot_at=stamp,
       pricing_exchange_rate_ves_per_usd=rate where id=j.play_id and status='draft';
   end if;
   update public.crm_plays set status='active',activated_at=stamp,activated_by_user_id=auth.uid()
   where id=j.play_id and status='frozen';
   if not found then raise exception 'No se pudo compartir la jugada' using errcode='P6007';end if;
 end loop;
 -- A single private budget, never multiplied by the number of operational arms.
 if projected is null or projected>(src#>>'{definition,plannedBudgetUsd}')::numeric
   then raise exception 'Revisar el presupuesto común' using errcode='P6007';end if;
 for job in select m.id,q.advisor,q.brand,q.step,(schedule->>q.client::text)::date work_day
   from app_private.crm_b6_queue_v1(p_id) q
   join app_private.crm_b6_play_v1 x on x.draft=p_id and x.group_key=q.group_key
   join public.crm_play_members m on m.play_id=x.play_id and m.client_id=q.client and m.advisor_id_snapshot=q.advisor
   order by m.id
 loop
   insert into app_private.crm_b4_work_v1(mid,advisor,contact_only,allow_follow)
   values(job.id,job.advisor,job.step='contact',job.step='launched' and p_follow);
   perform app_private.crm_b4_plan_task_v1(job.id,job.step,job.work_day,'schedule');
   if not exists(select from app_private.crm_b4_link_v1 l join app_private.daily_tasks_v1 t on t.id=l.task
     where l.member=job.id and l.live and l.step=job.step and t.brand=job.brand
       and t.advisor=job.advisor and t.status='open' and t.planned=job.work_day)
     then raise exception 'Falta la tarea en la marca correspondiente' using errcode='P6007';end if;
   created:=created+1;
 end loop;
 if created<>n or clock_timestamp()>=until_at or clock_timestamp()::date<>current_date
   then raise exception 'Entrega incompleta o fuera de plazo' using errcode='P6007';end if;
 return jsonb_build_object('ok',true,'count',created);
end $launch$;
create function public.crm_b6_activate_v1(
 p_id uuid,p_version int,p_day date,p_max int,p_follow boolean,p_preview boolean default false)
returns jsonb language sql volatile security invoker set search_path=''
as 'select app_private.crm_b6_activate_v1(p_id,p_version,p_day,p_max,p_follow,p_preview)';
revoke all on function public.crm_b6_activate_v1(uuid,int,date,int,boolean,boolean),
 app_private.crm_b6_activate_v1(uuid,int,date,int,boolean,boolean) from public,anon,authenticated,service_role;
grant execute on function public.crm_b6_activate_v1(uuid,int,date,int,boolean,boolean),
 app_private.crm_b6_activate_v1(uuid,int,date,int,boolean,boolean) to authenticated;
commit;
