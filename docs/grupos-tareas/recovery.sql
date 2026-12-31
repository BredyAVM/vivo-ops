-- Install after reserve.sql. The private, authenticated Admin action records
-- the reference of a completed reconciliation for a failure of the local.
-- It never issues a cheque, extends eligibility or releases the existing hold.
begin;
create function app_private.crm_b6_authorize_recovery_v1(
 p_order bigint, p_member bigint, p_revision integer, p_reference uuid)
returns jsonb language plpgsql volatile security invoker set search_path='' set timezone='America/Caracas' as $recover$
declare
 r app_private.crm_b6_reservation_v1%rowtype;
 who uuid:=auth.uid(); stamped timestamptz; decision jsonb;
begin
 if who is null or not exists(select from public.profiles a join public.user_roles ur on ur.user_id=a.id
                                 where a.id=who and a.is_active and ur.role='admin') then
   raise exception 'Solo Administración puede conciliar esta promesa.' using errcode='42501';
 end if;
 if p_reference is null or p_reference='00000000-0000-0000-0000-000000000000' or p_revision is null
    or current_setting('transaction_isolation')<>'read committed' then raise no_data_found;end if;
 -- The installed reconciliation serializes on customer, order, participant,
 -- lines and reservation, and checks status independently of any B4 refresh.
 perform app_private.crm_b6_reconcile_order_v1(p_order,p_member);
 select * into strict r from app_private.crm_b6_reservation_v1
   where order_id=p_order and member_id=p_member and revision=p_revision for update;
 if r.recovery_ref is not null then
   if (r.recovery_ref,r.recovery_actor) is distinct from (p_reference,who)
      or (r.state='cancelled' and not app_private.crm_b6_clean_cancellation_v1(r))
   then raise no_data_found;end if;
   stamped:=r.recovery_at;
 else
   perform 1 from app_private.crm_b6_switch_v1 where enabled for share;
   if not found or not app_private.crm_b6_clean_cancellation_v1(r)
      or not exists(select from public.crm_play_members m
         join app_private.crm_b6_play_v1 x on x.play_id=m.play_id and x.kind='benefit' and x.brand=r.brand
         join public.clients c on c.id=m.client_id and c.is_active and c.primary_advisor_id=r.advisor_id
         where m.id=p_member and m.client_id=r.client_id and m.advisor_id_snapshot=r.advisor_id
           and m.benefit_status='available' and m.workflow_status not in ('removed','closed','not_applicable','not_interested')
           and to_jsonb(m.play_id)=r.evidence->'playId'
           and to_jsonb((extract(epoch from c.advisor_assignment_updated_at)*1000000)::bigint)=r.evidence->'ownerSince')
   then raise no_data_found;end if;
   stamped:=clock_timestamp();
   if r.brand='vivo' and ((r.evidence#>>'{quote,expiresAt}')::timestamptz>stamped) is not true
     then raise no_data_found;end if;
   if r.brand='muerdeme' and not exists(
     select from public.crm_play_members m
       join public.crm_plays p on p.id=m.play_id and p.status='active'
       join app_private.crm_b6_play_v1 x on x.play_id=m.play_id
       join app_private.crm_b6_batch_v1 b on b.draft=x.draft
       join app_private.crm_group_history_v1 h on (h.id,h.version)=(b.draft,b.revision)
       join lateral jsonb_array_elements(h.plan->'groups') g on g->>'id'=x.group_key
       where m.id=p_member and g#>>'{menuOffer,arm}'=r.evidence#>>'{quote,arm}'
         and stamped>=p.starts_at and stamped<p.ends_at
         and stamped::date between (g#>>'{menuOffer,weekStartsOn}')::date and (g#>>'{menuOffer,weekStartsOn}')::date+3
         and stamped::time between time '17:00' and time '21:00'
   ) then raise no_data_found;end if;
   update app_private.crm_b6_reservation_v1 set recovery_ref=p_reference,recovery_actor=who,recovery_at=stamped,
     updated_at=stamped, history=history||jsonb_build_array(jsonb_build_object(
       'state','cancelled','reason','local_failure_reconciled','actor',who,'reference',p_reference,
       'at',stamped,'revision',p_revision))
     where order_id=p_order and state='cancelled' and recovery_ref is null;
   if not found then raise no_data_found;end if;
 end if;
 decision:=jsonb_build_object('orderId',p_order,'memberId',p_member,'brand',r.brand,'revision',p_revision,
    'reference',p_reference,'authorizedAt',stamped,'writable',false,'redeemable',false);
 return decision;
exception when no_data_found or too_many_rows or unique_violation then
 raise exception 'Revisa la anulación y su conciliación antes de recuperar el beneficio.' using errcode='P6403';
end $recover$;
revoke all on function app_private.crm_b6_authorize_recovery_v1(bigint,bigint,integer,uuid)
 from public,anon,authenticated,service_role;
commit;
