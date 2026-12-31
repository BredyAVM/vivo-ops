-- Laboratory candidate after recovery.sql. Both switches default OFF.
-- No raw access to reservations and no execution grant on the private writer.
begin;
set local lock_timeout='2s';
alter table app_private.crm_b6_switch_v1 add column recovery_enabled boolean not null default false;

create function public.crm_b6_recovery_read_v1(p_order bigint)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='America/Caracas'
as $read$
declare
 r app_private.crm_b6_reservation_v1%rowtype;
 h record; result jsonb; signature text; at_time timestamptz:=clock_timestamp();
begin
 if not exists(select from public.profiles a join public.user_roles ur on ur.user_id=a.id
    where a.id=auth.uid() and a.is_active and ur.role='admin')
 then raise exception 'Solo Administración puede conciliar.' using errcode='42501'; end if;
 if not exists(select from app_private.crm_b6_switch_v1 where enabled and recovery_enabled) then return null;end if;
 select * into r from app_private.crm_b6_reservation_v1 where order_id=p_order;
 if not found then return null;end if;
 select o.status,o.extra_fields#>'{pricing,b6_credit}' receipt,o.last_modified_at changed,
        p.status play_status,p.starts_at,p.ends_at,m.workflow_status,m.benefit_status,m.play_id,
        c.advisor_assignment_updated_at ownership,c.primary_advisor_id,c.is_active
   into h from public.orders o
   join public.clients c on c.id=o.client_id and c.id=r.client_id
   join public.crm_play_members m on m.id=r.member_id and m.client_id=c.id and m.advisor_id_snapshot=r.advisor_id
   join public.crm_plays p on p.id=m.play_id
   join app_private.crm_b6_play_v1 x on x.play_id=p.id and x.kind='benefit' and x.brand=r.brand
   where o.id=p_order and o.status::text='cancelled' and o.attributed_advisor_id=r.advisor_id
     and o.extra_fields#>'{pricing,b6_credit}' is not null;
 if not found or not app_private.crm_b6_receipt_matches_v1(r) then return null;end if;
 result:=jsonb_build_object('orderId',p_order,'brand',r.brand,'creditCents',r.credit_cents);
 if r.state='superseded' then return result||'{"status":"replaced"}';end if;
 if r.state not in ('reserved','cancelled') then return result||'{"status":"review"}';end if;
 -- Only a local copy for the read-only preview. Authorization below always
 -- performs the locked native reconciliation, including any unseen charges.
 signature:=md5(jsonb_build_array(p_order,r.member_id,r.revision,r.updated_at,r.state,r.brand,
   r.client_id,r.advisor_id,r.evidence,to_jsonb(h))::text);
 r.state:='cancelled';
 if not app_private.crm_b6_clean_cancellation_v1(r)
    or h.play_status::text is distinct from 'active' or h.is_active is not true
    or h.primary_advisor_id is distinct from r.advisor_id
    or h.benefit_status::text is distinct from 'available'
    or h.workflow_status::text in ('removed','closed','not_applicable','not_interested')
    or to_jsonb(h.play_id) is distinct from r.evidence->'playId'
    or to_jsonb((extract(epoch from h.ownership)*1000000)::bigint) is distinct from r.evidence->'ownerSince'
 then return result||'{"status":"review"}';end if;
 if (at_time>=h.starts_at and at_time<h.ends_at) is not true
    or (r.brand='vivo' and ((r.evidence#>>'{quote,expiresAt}')::timestamptz>at_time) is not true)
    or (r.brand='muerdeme' and not exists(
      select from app_private.crm_b6_play_v1 x join app_private.crm_b6_batch_v1 b on b.draft=x.draft
       join app_private.crm_group_history_v1 hist on (hist.id,hist.version)=(b.draft,b.revision)
       join lateral jsonb_array_elements(hist.plan->'groups') g on g->>'id'=x.group_key
       where x.play_id=h.play_id and g#>>'{menuOffer,arm}'=r.evidence#>>'{quote,arm}'
         and at_time::date between (g#>>'{menuOffer,weekStartsOn}')::date and (g#>>'{menuOffer,weekStartsOn}')::date+3
         and at_time::time between time '17:00' and time '21:00'))
 then return result||'{"status":"outside_window"}';end if;
 if r.recovery_ref is not null then return result||'{"status":"authorized"}';end if;
 return result||jsonb_build_object('status','pending','fingerprint',signature);
end $read$;

create function public.crm_b6_recovery_decide_v1(
 p_order bigint,p_request_id uuid,p_fingerprint text,p_local_failure boolean,p_reason text)
returns jsonb language plpgsql volatile security definer set search_path='' set timezone='America/Caracas'
as $decide$
declare
 r app_private.crm_b6_reservation_v1%rowtype; s jsonb; reason text:=btrim(p_reason);
 decision jsonb; event_id bigint;
begin
 if not exists(select from public.profiles a join public.user_roles ur on ur.user_id=a.id
    where a.id=auth.uid() and a.is_active and ur.role='admin')
 then raise exception 'Solo Administración puede conciliar.' using errcode='42501';end if;
 if p_local_failure is not true or p_request_id is null or p_order is null or p_order<1
    or p_fingerprint is null or p_fingerprint !~ '^[0-9a-f]{32}$'
    or reason is null or length(reason) not between 10 and 1000 or length(regexp_replace(reason,'[[:space:]]','','g'))<4
 then raise exception 'Confirma el fallo del local y explica la conciliación.' using errcode='22023';end if;
 select * into strict r from app_private.crm_b6_reservation_v1 where order_id=p_order;
 perform 1 from public.clients where id=r.client_id for update;
 perform 1 from public.orders where id=p_order for update;
 perform 1 from public.crm_play_members where id=r.member_id for update;
 perform 1 from public.order_items where order_id=p_order order by id for update;
 perform 1 from app_private.crm_b6_switch_v1 where enabled and recovery_enabled for share;
 if not found then raise no_data_found;end if;
 select * into strict r from app_private.crm_b6_reservation_v1 where order_id=p_order for update;
 if r.recovery_ref is not null then
   if r.recovery_actor is distinct from auth.uid() or r.recovery_ref<>p_request_id
      or not exists(select from jsonb_array_elements(r.history) j where j->>'reason'='local_failure_reconciled'
          and j->>'fingerprint'=p_fingerprint and j->>'detail'=reason and j->>'reference'=p_request_id::text)
   then raise no_data_found;end if;
   return jsonb_build_object('id',p_request_id,'recorded',true);
 end if;
 s:=public.crm_b6_recovery_read_v1(p_order);
 if s->>'status' is distinct from 'pending' or s->>'fingerprint' is distinct from p_fingerprint
 then raise no_data_found;end if;
 decision:=app_private.crm_b6_authorize_recovery_v1(p_order,r.member_id,r.revision,p_request_id);
 if decision->>'reference' is distinct from p_request_id::text then raise no_data_found;end if;
 -- Store the explanation privately. The shared timeline has only the reference.
 insert into public.order_timeline_events(order_id,order_number,event_type,event_group,title,message,
     severity,actor_user_id,payload)
   select o.id,o.order_number,'crm_b6_recovery_approved','approval','Promesa conciliada por Administración',
     'Se confirmó una incidencia del local. Se conserva la vigencia original.','info',auth.uid(),
     jsonb_build_object('reference',p_request_id,'local_failure',true)
     from public.orders o where o.id=p_order and o.status::text='cancelled'
     returning id into strict event_id;
 update app_private.crm_b6_reservation_v1 set history=jsonb_set(history,'{-1}',(history->-1)
       ||jsonb_build_object('fingerprint',p_fingerprint,'detail',reason,'eventId',event_id))
   where order_id=p_order and recovery_ref=p_request_id
     and history#>>'{-1,reason}'='local_failure_reconciled';
 if not found then raise no_data_found;end if;
 return jsonb_build_object('id',p_request_id,'recorded',true);
exception when no_data_found or too_many_rows or unique_violation then
 raise exception 'Recarga el pedido y verifica la conciliación.' using errcode='P6404';
end $decide$;
revoke all on function public.crm_b6_recovery_read_v1(bigint),
 public.crm_b6_recovery_decide_v1(bigint,uuid,text,boolean,text) from public,anon,authenticated,service_role;
grant execute on function public.crm_b6_recovery_read_v1(bigint),
 public.crm_b6_recovery_decide_v1(bigint,uuid,text,boolean,text) to authenticated;
commit;
