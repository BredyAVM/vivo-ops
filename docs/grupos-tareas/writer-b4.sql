-- Refresh the private uses on the installed agenda path. Do not make
-- charging or kitchen status changes run B4 tasks or write CRM contacts.
begin;
set local lock_timeout='2s';
create function app_private.crm_b6_refresh_uses_v1(is_admin boolean)
returns void language plpgsql security invoker set search_path='' as $refresh$
declare x record;
begin
 for x in
   select r.order_id,r.member_id from app_private.crm_b6_reservation_v1 r
   join public.orders o on o.id=r.order_id
   join public.clients c on c.id=r.client_id
   where (is_admin or (r.advisor_id=auth.uid() and c.primary_advisor_id=auth.uid()
        and c.is_active and o.source::text='advisor' and o.attributed_advisor_id=auth.uid()))
     and ((r.state='reserved' and o.status::text in ('cancelled','delivered'))
       or (r.state in ('reserved','delivered') and exists(
          select from public.money_movements mm where mm.order_id=r.order_id
            and (mm.status::text<>'confirmed' or mm.direction::text<>'inflow' or mm.movement_type::text<>'order_payment')))
       or (r.state='delivered' and o.status::text<>'delivered'))
   order by r.client_id,r.order_id
 loop
   perform app_private.crm_b6_reconcile_order_v1(x.order_id,x.member_id);
 end loop;
end $refresh$;
revoke all on function app_private.crm_b6_refresh_uses_v1(boolean) from public,anon,authenticated,service_role;

-- Keep statistics read-only. A still-pending agenda refresh is not permission
-- to count an unpaid or reversed order. Never double count a classic redemption.
create function app_private.crm_b6_delivered_at_v1(r app_private.crm_b6_reservation_v1)
returns timestamptz language sql stable security invoker set search_path='' as $delivered$
 select max(e.created_at)
 from public.orders o join public.order_events e on e.order_id=o.id and e.event='delivered'
 join lateral public.get_order_financial_state(o.id) f on f.order_id=o.id
 where r.state in ('reserved','delivered') and o.id=r.order_id and o.status::text='delivered'
   and o.total_usd>0 and f.confirmed_paid_usd=o.total_usd and f.pending_usd=0 and f.total_usd=o.total_usd
   and f.payment_status='paid' and f.voided_movements_count=0 and f.pending_reports_count=0
   and f.client_fund_used_usd=0 and f.overpaid_usd=0 and app_private.crm_b6_receipt_matches_v1(r)
   and not exists(select from public.order_balance_adjustments_v1 ba where ba.order_id=o.id)
   and not exists(select from public.crm_play_redemptions d where d.play_member_id=r.member_id
     or (d.order_id=o.id and d.status in ('reserved','redeemed')))
   and o.total_usd=(select sum(m.amount_usd_equivalent) from public.money_movements m where m.order_id=o.id
     having bool_and((m.status='confirmed' and m.direction='inflow' and m.movement_type='order_payment'
        and m.amount_usd_equivalent>0 and m.confirmed_at between r.reserved_at and statement_timestamp()) is true))
 having count(*)=1 and max(e.created_at) between r.reserved_at and statement_timestamp()
$delivered$;
revoke all on function app_private.crm_b6_delivered_at_v1(app_private.crm_b6_reservation_v1) from public,anon,authenticated,service_role;

do $integration$
declare x record; src text;
begin
 for x in select * from (values
 ('app_private.crm_b4_reconcile_v1(boolean)'::regprocedure,
  $a$ for row_to_close in$a$,$b$ perform app_private.crm_b6_refresh_uses_v1(is_admin);
 for row_to_close in$b$),
 ('app_private.crm_b4_reconcile_v1(boolean)'::regprocedure,
  $a$when m.benefit_status='redeemed'$a$,$b$when exists(select from app_private.crm_b6_reservation_v1 r
     where r.member_id=m.id and r.state='delivered') then 'Canje'
   when exists(select from app_private.crm_b6_reservation_v1 r
     where r.member_id=m.id and r.state in ('review','cancelled')) then 'Revisar beneficio'
   when m.benefit_status='redeemed'$b$),
 ('app_private.crm_b4_record_v1(bigint,integer,text,date,text)'::regprocedure,
  $a$if not found or w.closed or w.rev<>p_version$a$,
  $b$if not found or w.closed or w.rev<>p_version or exists(
    select from app_private.crm_b6_reservation_v1 r where r.member_id=p_member and r.state<>'superseded')$b$),
 ('app_private.crm_b4_status_v1(bigint[])'::regprocedure,
  $a$when w.closed or j.status<>'active'$a$,$b$when w.closed or exists(
    select from app_private.crm_b6_reservation_v1 r where r.member_id=w.mid and r.state<>'superseded') or j.status<>'active'$b$),
 ('app_private.crm_b4_statistics_v1(bigint)'::regprocedure,
  $a$group by a.mid,r.order_id$a$,$b$group by a.mid,r.order_id
   union all
   select a.mid,r.order_id,r.reserved_at,observed.at_time,true
   from audience a join app_private.crm_b6_reservation_v1 r on r.member_id=a.mid and r.brand=play_brand
   cross join lateral (select app_private.crm_b6_delivered_at_v1(r) at_time) observed
   where r.state in ('reserved','delivered') and observed.at_time is not null$b$)
 ) as edits(fn,anchor,replacement) loop
   select pg_get_functiondef(oid) into src from pg_proc where oid=x.fn and proowner=current_user::regrole;
   if src is null or cardinality(string_to_array(src,x.anchor))<>2 then
      raise exception 'Verifica el contrato de B4 para %',x.fn;end if;
   execute replace(src,x.anchor,x.replacement);
 end loop;
end $integration$;
commit;
