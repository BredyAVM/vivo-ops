-- B6 / VF22 / CO25. Development-only read model, never a grant, payment or
-- reservation. Both identifiers must resolve to the same client. The caller
-- supplies no amount, date, business rule, group, first purchase or payment.
-- No public wrapper, trigger, cron, mutation or grant. A future authorized
-- writer must lock the native opportunity, client and order and re-read it.
begin;
set local lock_timeout='2s';

-- Same cumulative rounding as the installed family coupon (20261109185549).
-- Reconcile an actual credit, never deduct it a second time. A partial credit
-- is an exception, not permission to issue a partial $4 cheque.
create function app_private.crm_b6_cheque_split_v1(cents integer)
returns jsonb language sql immutable strict security invoker set search_path='' as $$
 select case when cents between 0 and 400 then
   jsonb_build_object('advisorCents',round(cents/4.0)::int,'vivoCents',cents-round(cents/4.0)::int)
 end
$$;

-- The native minimum already excludes CRM lines (including a paid upgrade),
-- delivery and Muérdeme, and applies the saved ordinary discount. Never count
-- the difference of a partly subsidized line as an independent paid drink.
create function app_private.crm_b6_cheque_facts_v1(p_order bigint)
returns table(base_cents bigint,total_cents bigint,verified_at timestamptz,
 first_cash timestamptz,has_cash boolean,problem text)
language plpgsql stable security invoker set search_path='' as $facts$
declare o public.orders%rowtype; f record; movements record; delivery timestamptz;
begin
 select * into strict o from public.orders where id=p_order;
 base_cents:=(100*app_private.crm_paid_products_subtotal_v1(p_order))::bigint;
 total_cents:=(100*o.total_usd)::bigint;
 if base_cents is null or total_cents is null or total_cents<0 or
    exists(select from public.order_balance_adjustments_v1 where order_id=p_order) or
    not exists(select from public.order_items where order_id=p_order) or exists(
     select from public.order_items i left join public.products p on p.id=i.product_id
     where i.order_id=p_order and (p.id is null or i.line_total_usd is null or
       coalesce(p.extra_fields->>'commercial_brand','vivo') not in ('vivo','muerdeme')
       or (i.line_total_usd>0 and i.crm_play_member_id is null and
           (i.reward_grant_id is not null or p.type::text='gambit'))))
 then problem:='line_evidence'; return next;return;end if;
 select s.* into f from public.get_order_financial_state(p_order) s where s.order_id=p_order;
 if not found or f.total_usd is distinct from o.total_usd or f.order_status is distinct from o.status::text
   or f.payment_status is null or f.pending_usd is null or f.confirmed_paid_usd is null
   or f.voided_movements_count is distinct from 0 or f.pending_reports_count is distinct from 0
   or f.client_fund_used_usd is distinct from 0::numeric or f.overpaid_usd is distinct from 0::numeric
   or f.payment_status not in ('paid','unpaid','partial')
 then problem:='financial_review';return next;return;end if;
 select min(m.confirmed_at) first_at,max(m.confirmed_at) last_at,
   sum(m.amount_usd_equivalent) usd,
   bool_or(m.confirmed_at is null or m.confirmed_at<o.created_at or m.confirmed_at>statement_timestamp()
      or m.amount_usd_equivalent is null or m.amount_usd_equivalent<=0
      or m.status<>'confirmed' or m.direction<>'inflow' or m.movement_type<>'order_payment') unclear
 into movements from public.money_movements m where m.order_id=p_order;
 -- No precise completion timestamp can be inferred from a waiver, a refund,
 -- a fund transfer, a later adjustment, or a mismatched currency snapshot.
 if movements.unclear or coalesce(movements.usd,0)<>f.confirmed_paid_usd
   or (f.payment_status='paid' and (f.pending_usd>0.005 or f.confirmed_paid_usd<>o.total_usd))
   or (f.payment_status='unpaid' and f.confirmed_paid_usd<>0)
 then problem:='payment_evidence';return next;return;end if;
 first_cash:=movements.first_at;
 has_cash:=first_cash is not null or f.confirmed_paid_usd>0;
 select max(created_at) into delivery from public.order_events
 where order_id=p_order and event='delivered' having count(*)=1;
 if o.status='delivered' and (delivery is null or delivery<o.created_at or delivery>statement_timestamp())
 then problem:='delivery_evidence';
 elsif o.status='delivered' and f.payment_status='paid' and movements.last_at is not null
   and base_cents>0 and total_cents>0
 then verified_at:=greatest(delivery,movements.last_at);
 end if;
 return next;
end $facts$;

create function app_private.crm_b6_cheque_v1(p_order bigint,p_member bigint)
returns jsonb language plpgsql stable security invoker set search_path='' set timezone='America/Caracas' as $cheque$
declare
 target record; item record; facts record; previous record; usage_row record;
 first_at timestamptz; expires timestamptz; reviewed timestamptz; nc boolean;
 seen integer:=0; actual integer; result jsonb:=jsonb_build_object(
   'orderId',p_order,'state','review','eligibleCents',null,'discountCents',0,
   'consumed',false,'advisorCents',0,'vivoCents',0,'writable',false);
begin
 -- Never infer a cheque from the old coupon, a similar title or a $4 gift.
 -- Only the reviewed draft carries the marker. Activation remains blocked.
 select m.client_id,m.advisor_id_snapshot,m.workflow_status,m.created_at member_since,
    p.status play_status,p.starts_at,p.ends_at,p.rules_snapshot->>'play_type' kind,
    c.generated_at cut_at,b.locked_at,w.sent,w.finished,w.closed,cl.primary_advisor_id,
    cl.advisor_assignment_updated_at,cl.is_active,
    o.created_at,o.status,o.source,o.attributed_advisor_id
 into target from public.crm_play_members m join public.orders o on o.client_id=m.client_id
 join public.clients cl on cl.id=m.client_id
 join public.crm_plays p on p.id=m.play_id
 join app_private.crm_b6_play_v1 gp on gp.play_id=p.id and gp.brand='vivo' and gp.kind='benefit'
 join app_private.crm_b6_batch_v1 b on b.draft=gp.draft
 join app_private.crm_group_history_v1 h on (h.id,h.version)=(b.draft,b.revision)
 join app_private.crm_group_cuts_v1 c on c.cut_id=h.cut_id
 join app_private.crm_b4_work_v1 w on w.mid=m.id and not w.contact_only and w.advisor=m.advisor_id_snapshot
 join lateral jsonb_array_elements(h.plan->'groups') g on g->>'id'=gp.group_key and g->>'kind'='benefit'
 where o.id=p_order and m.id=p_member
   and p.rules_snapshot @> '{"b6":true,"b6_brand":"vivo","b6_contact_only":false}'::jsonb
   and not(p.rules_snapshot ? 'coupon_draft') and p.rules_snapshot->>'play_type' in ('new_client','reconnect')
   and p.purchase_requirement_mode='minimum_order' and p.minimum_order_amount_usd=15
   and p.benefit_recurrence_mode='once' and p.benefit_stack_policy='one_per_order'
   and c.source#>>'{definition,brand}'='vivo' and c.source#>>'{definition,kind}'=p.rules_snapshot->>'play_type'
   and g->'benefits'='[]'::jsonb and nullif(g->'coupon','null'::jsonb) is null
   and g->'cheque'=jsonb_build_object('version',1,'kind',p.rules_snapshot->>'play_type',
     'valueCents',400,'minimumCents',1500)
   and exists(select from app_private.crm_b6_queue_v1(gp.draft) q where q.client=m.client_id
      and q.advisor=m.advisor_id_snapshot and q.group_key=gp.group_key and q.brand='vivo' and q.step='launched');
 if not found or not exists(select from public.profiles pr join public.user_roles ur on ur.user_id=pr.id
   where pr.is_active and pr.id=auth.uid() and (ur.role in ('master','admin')
     or (ur.role='advisor' and pr.id=target.advisor_id_snapshot)))
 then return result||'{"state":"unavailable"}';end if;
 nc:=target.kind='new_client';
 if target.starts_at is null or target.ends_at is null or target.created_at<target.locked_at
    or target.created_at<target.starts_at or target.created_at>statement_timestamp()
    or target.status='cancelled'
 then return result||'{"reason":"order_timing"}';end if;
 select * into strict facts from app_private.crm_b6_cheque_facts_v1(p_order);
 if facts.problem is not null then return result||jsonb_build_object('reason',facts.problem);end if;
 result:=result||jsonb_build_object('eligibleCents',facts.base_cents);

 -- NC requires one independently/verifiably completed ordinary purchase.
 -- Imported positive sales cannot establish its payment timestamp.
 if nc and exists(select from public.commercial_vivo_order_facts f where f.client_id=target.client_id
   and f.fact_origin<>'live' and f.event_kind='purchase' and f.net_total_usd>0)
 then return result||'{"reason":"historical_purchase"}';end if;
 -- Count recovered customers irrespective of the cashier or advisor. Do not
 -- skip a pending competing order, and do not reopen a promise after a reversal.
 for item in select o.id,o.status,o.created_at from public.orders o
   where o.client_id=target.client_id and o.id<>p_order
     and (nc or o.created_at>=target.cut_at or o.status not in ('delivered','cancelled')
       or exists(select from public.order_events ev where ev.order_id=o.id and ev.event='delivered' and ev.created_at>=target.cut_at)
       or exists(select from public.money_movements mm where mm.order_id=o.id and mm.confirmed_at>=target.cut_at))
     and (o.status<>'cancelled' or exists(select from public.crm_play_redemptions r
       where r.order_id=o.id and r.play_member_id=p_member))
   order by o.created_at,o.id
 loop
   select * into strict previous from app_private.crm_b6_cheque_facts_v1(item.id);
   if previous.problem is not null then return result||'{"reason":"prior_review"}';end if;
   continue when previous.base_cents=0;
   if previous.verified_at is null then return result||'{"reason":"competing_order"}';end if;
   if previous.verified_at>=target.cut_at then
     if previous.verified_at<target.created_at then
       return result||'{"state":"already_consumed","consumed":true,"reason":"prior_purchase"}';
     end if;
     if facts.verified_at is not null and facts.verified_at<item.created_at then continue;end if;
     return result||'{"reason":"overlapping_orders"}';
   end if;
   seen:=seen+1;first_at:=previous.verified_at;
   if nc and seen>1 then return result||'{"reason":"not_second"}';end if;
 end loop;
 if nc and seen<>1 then return result||'{"reason":"first_purchase_missing"}';end if;
 expires:=case when nc then least(target.ends_at,first_at+interval '336 hours') else target.ends_at end;
 result:=result||jsonb_build_object('expiresAt',expires);
 if exists(select from public.crm_play_redemptions r where r.play_member_id=p_member
   and (r.order_id<>p_order or r.status='voided'))
 then return result||'{"reason":"existing_or_reversed_use"}';end if;
 select count(*) n,count(distinct r.order_item_id) lines,
   min(r.reserved_at) reserved,max(r.reserved_at) last_reserved,
   bool_and(r.status='redeemed' and r.redeemed_at is not null) delivered,
   sum(r.benefit_credit_usd) used,sum(r.advisor_charge_usd) advisor,sum(r.company_cost_usd) company,
   bool_and((i.id is not null and i.order_id=p_order and i.crm_play_member_id=p_member
      and i.product_id=r.product_id and i.qty=r.quantity and i.qty>0
      and coalesce(prod.extra_fields->>'commercial_brand','vivo')='vivo'
      and not app_private.crm_is_delivery_product_v1(prod.name,prod.sku)
      and i.crm_coupon_source_currency='USD' and i.crm_coupon_source_currency=r.coupon_source_currency
      and i.crm_coupon_source_amount=r.coupon_source_amount
      and round(i.crm_coupon_source_amount*i.qty,2)=i.line_total_usd+i.crm_coupon_discount_usd
      and i.crm_coupon_discount_usd is not distinct from r.benefit_credit_usd
      and r.reserved_at is not null and r.benefit_credit_usd>0
      and r.benefit_credit_usd=r.benefit_value_usd) is true) linked
 into usage_row from public.crm_play_redemptions r left join public.order_items i on i.id=r.order_item_id
 left join public.products prod on prod.id=i.product_id
 where r.order_id=p_order and r.play_member_id=p_member;
 if usage_row.n>0 then
   if target.source::text not in ('advisor','master') or target.attributed_advisor_id is distinct from target.advisor_id_snapshot
      or usage_row.lines<>usage_row.n or not coalesce(usage_row.linked,false) or usage_row.reserved is null
      or usage_row.reserved<target.created_at or usage_row.last_reserved>=expires
      or (facts.first_cash is not null and facts.first_cash<usage_row.last_reserved)
      or exists(select from public.crm_play_redemptions r where r.order_id=p_order
        and r.play_member_id<>p_member and r.status in ('reserved','redeemed'))
      or usage_row.used is null or usage_row.used not between 0.01 and 4
   then return result||'{"reason":"receipt_or_timing"}';end if;
   if not usage_row.delivered or facts.verified_at is null then return result||'{"state":"reserved"}';end if;
   -- Exercise only the unambiguous USD path. A saved ordinary discount,
   -- tax/fee adjustment or missing line requires reconciliation of the exact
   -- order pricing snapshot, not an inferred second discount.
   if facts.total_cents is distinct from (
      select round(sum(i.line_total_usd)*100)::bigint from public.order_items i where i.order_id=p_order)
      or exists(select from public.order_items i where i.order_id=p_order and
       (i.reward_grant_id is not null or (i.crm_play_member_id is not null and i.crm_play_member_id<>p_member)
        or (i.crm_play_member_id=p_member and not exists(select from public.crm_play_redemptions r
          where r.order_item_id=i.id and r.order_id=p_order and r.play_member_id=p_member))))
   then return result||'{"reason":"receipt_total_review"}';end if;
   actual:=(usage_row.used*100)::int;
   if usage_row.advisor is distinct from round(usage_row.used/4,2)
     or usage_row.company is distinct from usage_row.used-usage_row.advisor
   then return result||'{"reason":"split_mismatch"}';end if;
   -- Restoring a subsidized line to the minimum without an immutable pre-cheque
   -- snapshot would be a false positive. Retain exceptions, never grant again.
   return result||app_private.crm_b6_cheque_split_v1(actual)||
     jsonb_build_object('consumed',true,'discountCents',actual,'state',
       case when actual<>400 then 'partial_credit_review'
            when facts.base_cents<1500 then 'minimum_snapshot_review' else 'applied' end);
 end if;
 if target.created_at>=expires then return result||'{"state":"expired"}';end if;
 if facts.base_cents=0 then return result||'{"state":"not_purchase"}';end if;
 if facts.verified_at is not null then
   -- A spontaneous purchase may precede the greeting. It still consumes the
   -- opportunity. A missed promise is not a waiver or an invitation to reissue.
   return result||jsonb_build_object('consumed',true,'state',
     case when facts.base_cents<1500 then 'below_minimum_consumed'
          when target.finished then 'promise_review' else 'spontaneous' end);
 end if;
 if facts.has_cash then return result||'{"reason":"payment_started"}';end if;
 if statement_timestamp()>=expires then return result||'{"state":"expired"}';end if;
 if target.source::text not in ('advisor','master') or target.attributed_advisor_id is distinct from target.advisor_id_snapshot
    or target.primary_advisor_id is distinct from target.advisor_id_snapshot or target.is_active is not true
    or target.advisor_assignment_updated_at is null or target.advisor_assignment_updated_at>=target.cut_at
    or target.play_status<>'active' or target.workflow_status in ('removed','closed','not_applicable','not_interested')
    or not exists(select from app_private.crm_b6_switch_v1 where enabled)
 then return result||'{"reason":"owner_or_channel"}';end if;
 if exists(select from public.order_items i where i.order_id=p_order and (i.crm_play_member_id is not null
    or i.reward_grant_id is not null))
   or exists(select from public.crm_play_redemptions r where r.order_id=p_order and r.status in ('reserved','redeemed'))
 then return result||'{"reason":"another_incentive"}';end if;
 if facts.base_cents<1500 or facts.total_cents<facts.base_cents then return result||'{"state":"below_minimum"}';end if;
 select max(h.at_time) into reviewed from app_private.crm_b4_history_v1 h
   where h.mid=p_member and h.actor=target.advisor_id_snapshot and h.step='launched';
 if not target.finished or not target.sent or reviewed is null or reviewed<target.locked_at
   or reviewed>statement_timestamp()
 then return result||'{"reason":"promise_unverified"}';end if;
 -- Withdrawing a follow-up on cancellation must not revoke the same
 -- reconciled promise. Never reopen the work or bypass any other closure.
 if target.closed then
   if to_regclass('app_private.crm_b6_reservation_v1') is null then
     return result||'{"reason":"promise_unverified"}';
   end if;
   if not exists(
     select from app_private.crm_b6_reservation_v1 old
     join app_private.crm_b4_work_v1 w on w.mid=old.member_id
     join app_private.crm_b4_history_v1 h on h.mid=w.mid and h.rev=w.rev
       and h.step='withdraw' and h.reason='Revisar beneficio'
     where old.member_id=p_member and old.brand='vivo' and old.client_id=target.client_id
       and old.advisor_id=target.advisor_id_snapshot and old.recovery_ref is not null
       and old.order_id<>p_order and old.recovery_at<=target.created_at
       and (old.state='cancelled' or (old.state='superseded' and exists(
         select from app_private.crm_b6_reservation_v1 live where live.prior_order_id=old.order_id
           and live.member_id=p_member and live.state='reserved' and live.order_id=p_order)))
   ) then return result||'{"reason":"promise_unverified"}';end if;
 end if;
 -- Indicative only. No point of sale has yet persisted this fixed discount.
 return result||jsonb_build_object('state','quote','quotedCents',400,'projectedTotalCents',facts.total_cents-400);
end $cheque$;
revoke all on function app_private.crm_b6_cheque_split_v1(integer),
 app_private.crm_b6_cheque_facts_v1(bigint),app_private.crm_b6_cheque_v1(bigint,bigint)
 from public,anon,authenticated,service_role;
commit;
