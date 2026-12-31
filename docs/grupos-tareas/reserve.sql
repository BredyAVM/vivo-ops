-- Laboratory only, inside the trusted order transaction. No grants to API
-- roles, no public benefit, no mutation of orders, inventory or payments.
begin;
create table app_private.crm_b6_reservation_v1(
 member_id bigint not null references public.crm_play_members(id),
 order_id bigint primary key references public.orders(id),
 client_id bigint not null references public.clients(id),
 advisor_id uuid not null, actor uuid not null,
 brand text not null check(brand in ('vivo','muerdeme')),
 state text not null check(state in ('reserved','cancelled','delivered','review','superseded')),
 recovery_ref uuid unique, recovery_actor uuid, recovery_at timestamptz,
 prior_order_id bigint unique references app_private.crm_b6_reservation_v1(order_id),
 check((recovery_ref is null and recovery_actor is null and recovery_at is null and state<>'superseded')
    or (recovery_ref is not null and recovery_actor is not null and recovery_at is not null
        and state in ('cancelled','superseded'))),
 credit_cents bigint not null check(credit_cents>0),
 base_cents bigint not null check(base_cents>credit_cents),
 revision integer not null check(revision>0),
 evidence jsonb not null,history jsonb not null,
 reserved_at timestamptz not null,updated_at timestamptz not null
);
-- The historical cancelled receipt remains addressable by order. Only a
-- replacement in the SAME transaction can supersede an authorized hold.
create unique index crm_b6_member_reservation_v1
 on app_private.crm_b6_reservation_v1(member_id) where state<>'superseded';
create unique index crm_b6_first_menu_reservation_v1
 on app_private.crm_b6_reservation_v1(client_id) where brand='muerdeme' and state<>'superseded';
alter table app_private.crm_b6_reservation_v1 enable row level security;
revoke all on app_private.crm_b6_reservation_v1 from public,anon,authenticated,service_role;

-- Only price inputs, never buyer contact details or free text. Bind even a
-- rebasket with identical total and retain the two currency snapshots.
create function app_private.crm_b6_basket_v1(p_order bigint)
returns jsonb language sql stable security invoker set search_path='' as $basket$
 with basket as (
   select o.id, o.extra_fields#>'{pricing,fx_rate}' fx,
     coalesce((o.extra_fields#>>'{pricing,discount_pct}')::numeric,0) pct,
     o.extra_fields->'schedule' schedule
   from public.orders o where o.id=p_order and jsonb_typeof(o.extra_fields->'pricing')='object'
    and coalesce((o.extra_fields#>>'{pricing,invoice_tax_pct}')::numeric,0)=0
    and coalesce((o.extra_fields#>>'{payment,client_fund_used_usd}')::numeric,0)=0
    and (coalesce((o.extra_fields#>>'{pricing,discount_pct}')::numeric,0)=0
      or o.extra_fields#>'{pricing,discount_enabled}'='true'::jsonb)
 ), lines as (
   select sum(i.line_total_usd) usd,sum(i.line_total_bs_snapshot) bs,
    jsonb_agg(jsonb_build_object('item',i.id,'product',i.product_id,'qty',i.qty,
      'usd',i.line_total_usd,'bs',i.line_total_bs_snapshot) order by i.id) snapshot
   from public.order_items i join basket h on h.id=i.order_id where i.order_id=p_order
   having bool_and((i.id>0 and i.product_id>0 and i.qty>0 and i.qty::text not in ('NaN','Infinity')
     and i.line_total_usd>=0 and i.line_total_bs_snapshot>=0
     and i.line_total_usd=round(i.line_total_usd,2) and i.line_total_bs_snapshot=round(i.line_total_bs_snapshot,2)
     and (i.pricing_fx_rate_snapshot is null or i.pricing_fx_rate_snapshot=(h.fx#>>'{}')::numeric)
     and i.crm_play_member_id is null and i.reward_grant_id is null
     and coalesce((to_jsonb(i)->>'crm_coupon_discount_usd')::numeric,0)=0) is true)
 )
 select jsonb_build_object('lines',snapshot,'pricing',jsonb_build_object('fx_rate',fx,'discount_pct',pct),
   'schedule',jsonb_build_object('date',schedule->'date','time',schedule->'time_24','asap',schedule->'asap'),
   'baseCents',(100*(usd-round(usd*pct/100,2)))::bigint,'baseBsCents',(100*(bs-round(bs*pct/100,2)))::bigint)
 from basket cross join lines where pct between 0 and 100 and (fx#>>'{}')::numeric>0
   and (fx#>>'{}') not in ('NaN','Infinity') and usd::text not in ('NaN','Infinity') and bs::text not in ('NaN','Infinity')
$basket$;

create function app_private.crm_b6_receipt_matches_v1(r app_private.crm_b6_reservation_v1)
returns boolean language sql stable security invoker set search_path='' as $receipt$
 select exists(select from public.orders o where o.id=r.order_id
    and (r.recovery_ref is null or o.status::text='cancelled')
    and (o.client_id,o.attributed_advisor_id)=(r.client_id,r.advisor_id)
    and 100*o.total_usd=r.base_cents-r.credit_cents
    and 100*o.total_bs_snapshot=(r.evidence->>'baseBsCents')::bigint-(r.evidence->>'creditBsCents')::bigint
    and o.extra_fields#>'{pricing,b6_credit}'=jsonb_build_object('memberId',r.member_id,'revision',r.revision,
      'brand',r.brand,'baseCents',r.base_cents,'creditCents',r.credit_cents,
      'creditBsCents',r.evidence->'creditBsCents','totalCents',r.base_cents-r.credit_cents)
    and app_private.crm_b6_basket_v1(o.id)=r.evidence-array['quote','certificate','bottleItem','creditBsCents','ownerSince','playId']::text[])
$receipt$;

-- Recheck the old receipt and financial state both at authorization and at
-- consumption. No reopening on a reversal, a payment, or a delivery attempt.
create function app_private.crm_b6_clean_cancellation_v1(r app_private.crm_b6_reservation_v1)
returns boolean language sql stable security invoker set search_path='' as $clean$
 select exists(
   select from public.orders o join lateral public.get_order_financial_state(o.id) f on f.order_id=o.id
   where o.id=r.order_id and o.status::text='cancelled' and r.state='cancelled'
     and app_private.crm_b6_receipt_matches_v1(r)
     and f.order_status::text='cancelled' and f.total_usd=o.total_usd
     and f.confirmed_paid_usd=0 and f.overpaid_usd=0 and f.client_fund_used_usd=0
     and f.voided_movements_count=0 and f.pending_reports_count=0
     and not exists(select from public.money_movements v where v.order_id=o.id)
     and not exists(select from public.order_events e where e.order_id=o.id and e.event::text='delivered')
     and not exists(select from public.order_balance_adjustments_v1 a where a.order_id=o.id)
     and not exists(select from public.crm_play_redemptions d where d.play_member_id=r.member_id or d.order_id=o.id)
 )
$clean$;

create function app_private.crm_b6_reserve_order_v1(
 p_order bigint,p_member bigint,p_certificate uuid default null,p_bottle_item bigint default null)
returns jsonb language plpgsql volatile security invoker set search_path='' as $reserve$
declare
 q jsonb; basket jsonb; proof jsonb; bind record; base bigint; local_base bigint;
 credit bigint; local_credit bigint; at_time timestamptz; prior boolean; recovered bigint; rev integer:=1;
 r app_private.crm_b6_reservation_v1%rowtype;
begin
 -- Native authorization, committed opportunity and deterministic row locks
 -- (client, order, membership, lines, switch) precede the private record.
 q:=app_private.crm_b6_recheck_order_v1(p_order,p_member,p_certificate,p_bottle_item);
 select o.client_id,o.attributed_advisor_id advisor,o.total_usd,o.total_bs_snapshot,o.created_at,
   o.extra_fields#>'{pricing,b6_credit}' receipt,x.brand,m.play_id,
   (extract(epoch from c.advisor_assignment_updated_at)*1000000)::bigint owner_since
 into strict bind
 from public.orders o join public.clients c on c.id=o.client_id and c.is_active
 join public.crm_play_members m on m.id=p_member and m.client_id=c.id
   and m.advisor_id_snapshot=o.attributed_advisor_id and m.advisor_id_snapshot=c.primary_advisor_id
 join app_private.crm_b6_play_v1 x on x.play_id=m.play_id and x.kind='benefit'
 where o.id=p_order and o.status::text in ('created','queued','confirmed')
   and c.advisor_assignment_updated_at<m.created_at and m.benefit_status='available'
   and m.workflow_status not in ('removed','closed','not_applicable','not_interested')
   and not exists(select from public.crm_play_redemptions d where
      d.play_member_id=p_member or (d.order_id=p_order and d.status in ('reserved','redeemed')))
   and not exists(select from public.order_balance_adjustments_v1 a where a.order_id=p_order)
   and not exists(select from public.money_movements v where v.order_id=p_order)
   and not exists(select from public.order_events e where e.order_id=p_order and e.event::text in ('delivered','cancelled'))
   and exists(select from public.get_order_financial_state(p_order) f where f.order_id=o.id
     and f.total_usd=o.total_usd and f.order_status=o.status::text and f.payment_status='unpaid'
     and f.confirmed_paid_usd=0 and f.pending_usd=o.total_usd and f.client_fund_used_usd=0
     and f.overpaid_usd=0 and f.voided_movements_count=0 and f.pending_reports_count=0);
 select * into r from app_private.crm_b6_reservation_v1
   where member_id=p_member and state<>'superseded' for update;
 prior:=found;
 if prior and r.state='cancelled' and r.recovery_ref is not null and r.order_id<>p_order then
   if bind.receipt is not null or bind.created_at is null or bind.created_at<r.recovery_at
      or (r.client_id,r.advisor_id,r.brand) is distinct from (bind.client_id,bind.advisor,bind.brand)
      or r.evidence->'ownerSince' is distinct from to_jsonb(bind.owner_since)
      or r.evidence->'playId' is distinct from to_jsonb(bind.play_id)
      or (bind.brand='muerdeme' and q->'arm' is distinct from r.evidence#>'{quote,arm}')
      or (bind.brand='vivo' and q->'expiresAt' is distinct from r.evidence#>'{quote,expiresAt}')
      or not exists(select from public.profiles p join public.user_roles ur on ur.user_id=p.id
                    where p.id=r.recovery_actor and p.is_active and ur.role='admin')
   then raise no_data_found;end if;
   perform 1 from public.orders where id=r.order_id for update;
   perform 1 from public.order_items where order_id=r.order_id order by id for update;
   if not app_private.crm_b6_clean_cancellation_v1(r) then raise no_data_found;end if;
   recovered:=r.order_id; rev:=r.revision+1; prior:=false;
 end if;
 if prior and ((r.member_id,r.order_id,r.client_id,r.advisor_id,r.brand,r.state)
       is distinct from (p_member,p_order,bind.client_id,bind.advisor,bind.brand,'reserved'::text)
    or r.evidence->'certificate' is distinct from coalesce(to_jsonb(p_certificate),'null'::jsonb)
    or r.evidence->'bottleItem' is distinct from coalesce(to_jsonb(p_bottle_item),'null'::jsonb)
    or r.evidence->'ownerSince' is distinct from to_jsonb(bind.owner_since)
    or r.evidence->'playId' is distinct from to_jsonb(bind.play_id))
 then raise no_data_found;end if;
 if bind.receipt is not null then
   -- A committed header already contains the reduction. Never discount it
   -- again or substitute another basket using that receipt.
   if not prior or not app_private.crm_b6_receipt_matches_v1(r)
      or (bind.brand='vivo' and (coalesce(q->>'state','') not in ('quote','below_minimum')
          or q->'eligibleCents' is distinct from r.evidence#>'{quote,eligibleCents}'
          or q->'expiresAt' is distinct from r.evidence#>'{quote,expiresAt}'
          or (q->>'state'='quote' and q->'allocationCents' is distinct from r.evidence#>'{quote,allocationCents}')))
      or (bind.brand='muerdeme' and q is distinct from r.evidence->'quote')
   then raise no_data_found;end if;
 else
   basket:=app_private.crm_b6_basket_v1(p_order);
   base:=(basket->>'baseCents')::bigint; local_base:=(basket->>'baseBsCents')::bigint;
   if basket is null or base is distinct from 100*bind.total_usd or local_base is distinct from 100*bind.total_bs_snapshot
     or q->'writable' is distinct from 'false'::jsonb or q->'redeemable' is distinct from 'false'::jsonb
   then raise no_data_found;end if;
   if bind.brand='vivo' and q->>'state'='quote' and q->'quotedCents'='400'::jsonb
      and (q->>'eligibleCents')::bigint>=1500 and (q->>'projectedTotalCents')::bigint=base-400
   then credit:=400;
   elsif bind.brand='muerdeme' and q->>'brand'='muerdeme' and q->>'arm' in ('A','B')
     and (q->>'differenceUsd')::numeric=round((q->>'differenceUsd')::numeric,2)
   then credit:=100*(q->>'differenceUsd')::numeric;
   else raise no_data_found;end if;
   local_credit:=round(credit*(basket#>>'{pricing,fx_rate}')::numeric);
   if credit is null or credit<=0 or credit>=base or local_credit is null or local_credit<=0 or local_credit>=local_base
      or (recovered is not null and credit<>r.credit_cents)
   then raise no_data_found;end if;
   proof:=basket||jsonb_build_object('quote',q,'certificate',p_certificate,'bottleItem',p_bottle_item,
      'creditBsCents',local_credit,'ownerSince',bind.owner_since,'playId',bind.play_id);
   if prior then
     if proof is distinct from r.evidence then raise no_data_found;end if;
   else
     at_time:=clock_timestamp();
     if recovered is not null then
       update app_private.crm_b6_reservation_v1 set state='superseded',updated_at=at_time,
         history=history||jsonb_build_array(jsonb_build_object('state','superseded','actor',auth.uid(),
           'at',at_time,'nextOrder',p_order,'revision',rev))
         where order_id=recovered and state='cancelled' and recovery_ref=r.recovery_ref;
       if not found then raise no_data_found;end if;
     end if;
     insert into app_private.crm_b6_reservation_v1(member_id,order_id,client_id,advisor_id,actor,brand,
        state,credit_cents,base_cents,revision,evidence,history,reserved_at,updated_at,prior_order_id)
     values(p_member,p_order,bind.client_id,bind.advisor,auth.uid(),bind.brand,'reserved',credit,base,rev,proof,
        jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('state','reserved','actor',auth.uid(),
          'at',at_time,'priorOrder',recovered))),at_time,at_time,recovered)
     returning * into r;
   end if;
 end if;
 return jsonb_build_object('state',r.state,'brand',r.brand,'creditCents',r.credit_cents,'revision',r.revision,
   'baseCents',r.base_cents,'totalCents',r.base_cents-r.credit_cents,'creditBsCents',r.evidence->'creditBsCents',
   'baseBsCents',r.evidence->'baseBsCents','evidence',r.evidence,'writable',false,'redeemable',false);
exception when no_data_found or too_many_rows or unique_violation then
 raise exception 'Revisa la oportunidad, la reserva y el importe del pedido.' using errcode='P6401';
end $reserve$;

-- Observe completion independently of the offer window. A reversal, payment
-- exception or cancellation never makes the same participation available.
create function app_private.crm_b6_reconcile_order_v1(p_order bigint,p_member bigint)
returns jsonb language plpgsql volatile security invoker set search_path='' as $reconcile$
declare
 r app_private.crm_b6_reservation_v1%rowtype;
 o public.orders%rowtype; cid bigint; next_state text; reason text;
 f record; cash record; delivery record; at_time timestamptz;
begin
 if current_setting('transaction_isolation')<>'read committed' then raise no_data_found; end if;
 select client_id into strict cid from app_private.crm_b6_reservation_v1 where order_id=p_order and member_id=p_member;
 perform 1 from public.clients where id=cid for update;
 select * into strict o from public.orders where id=p_order and client_id=cid for update;
 perform 1 from public.crm_play_members where id=p_member and client_id=cid for update;
 if not found then raise no_data_found;end if;
 perform 1 from public.order_items where order_id=p_order order by id for update;
 select * into strict r from app_private.crm_b6_reservation_v1
 where order_id=p_order and member_id=p_member and client_id=cid for update;
 if not exists(select from public.profiles a join public.user_roles ur on ur.user_id=a.id
    join public.clients c on c.id=cid where a.id=auth.uid() and a.is_active and
     (ur.role in ('admin','master') or (ur.role='advisor' and o.source::text='advisor'
       and a.id=r.advisor_id and c.primary_advisor_id=a.id and o.attributed_advisor_id=a.id)))
 then raise no_data_found;end if;
 if r.state in ('reserved','delivered') then
   next_state:=r.state;
   select * into strict f from public.get_order_financial_state(p_order) s where s.order_id=p_order;
   select count(*) n, max(created_at) last_at into delivery
     from public.order_events where order_id=p_order and event::text='delivered';
   select coalesce(sum(amount_usd_equivalent),0) amount,max(confirmed_at) last_at,
     bool_or((status='confirmed' and direction='inflow' and movement_type='order_payment'
       and amount_usd_equivalent>0 and confirmed_at>=greatest(o.created_at,r.reserved_at)
       and confirmed_at<=clock_timestamp()) is not true) uncertain
     into cash from public.money_movements where order_id=p_order;
   at_time:=clock_timestamp();
   if f.total_usd is distinct from o.total_usd or f.order_status is distinct from o.status::text
      or f.confirmed_paid_usd is distinct from cash.amount or cash.uncertain
      or f.voided_movements_count is distinct from 0 or f.client_fund_used_usd is distinct from 0::numeric
      or f.overpaid_usd is distinct from 0::numeric
      or exists(select from public.order_balance_adjustments_v1 where order_id=p_order)
      or exists(select from public.crm_play_redemptions where play_member_id=p_member
        or (order_id=p_order and status in ('reserved','redeemed')))
   then next_state:='review'; reason:='settlement_exception';
   elsif o.status::text='cancelled' then
     next_state:=case when r.state='reserved' and cash.amount=0 and delivery.n=0
       and f.pending_reports_count=0 then 'cancelled' else 'review' end;
     reason:='cancellation';
   elsif not app_private.crm_b6_receipt_matches_v1(r)
      or (o.status::text<>'delivered' and delivery.n>0)
      or (o.status::text='delivered' and (delivery.n<>1 or delivery.last_at is null
          or delivery.last_at<greatest(o.created_at,r.reserved_at) or delivery.last_at>at_time))
   then next_state:='review'; reason:='delivery_or_receipt';
   elsif o.status::text='delivered' and f.payment_status='paid' and f.pending_usd=0
      and f.pending_reports_count=0 and cash.amount=o.total_usd and cash.last_at is not null
   then next_state:='delivered'; reason:='paid_delivery';
   elsif r.state='delivered' then next_state:='review'; reason:='delivery_reversed';
   end if;
   if next_state<>r.state then
     update app_private.crm_b6_reservation_v1 set state=next_state,updated_at=at_time,
       history=history||jsonb_build_array(jsonb_build_object('state',next_state,'reason',reason,
         'actor',auth.uid(),'at',at_time,'deliveredAt',delivery.last_at,'lastPaymentAt',cash.last_at))
       where member_id=p_member and order_id=p_order returning * into r;
   end if;
 end if;
 return jsonb_build_object('state',r.state,'brand',r.brand,'revision',r.revision,'creditCents',r.credit_cents,
    'writable',false,'redeemable',false);
exception when no_data_found or too_many_rows then
 raise exception 'No se pudo conciliar esta reserva.' using errcode='P6402';
end $reconcile$;
revoke all on function app_private.crm_b6_basket_v1(bigint),
 app_private.crm_b6_clean_cancellation_v1(app_private.crm_b6_reservation_v1),
 app_private.crm_b6_receipt_matches_v1(app_private.crm_b6_reservation_v1),
 app_private.crm_b6_reconcile_order_v1(bigint,bigint),
 app_private.crm_b6_reserve_order_v1(bigint,bigint,uuid,bigint) from public,anon,authenticated,service_role;
commit;
