-- Internal allocation before any price write. The installed pre-benefit minimum
-- and the distribution of eligible cents must reconcile exactly.
begin;
create function app_private.crm_b6_allocation_v1(p_order bigint,p_member bigint) returns jsonb
language plpgsql stable security invoker set search_path='' as $allocation$
declare decision jsonb; eligible bigint; lines jsonb; amount numeric; projected numeric;
begin
 decision:=app_private.crm_b6_cheque_v1(p_order,p_member);
 if decision->>'state' is distinct from 'quote' then return decision; end if;
 eligible:=(decision->>'eligibleCents')::bigint;
 if eligible is null or eligible<1500 or decision->'quotedCents' is distinct from '400'::jsonb then
    raise exception 'Verifica el mínimo y el importe.' using errcode='P6301';end if;
 -- First round the aggregate ordinary discount, then distribute its residual
 -- cents deterministically. A second cumulative pass allocates the single $4.
 with paid as (
   select i.id, i.line_total_usd*100 raw_cents,
     (1-greatest(0,least(100,coalesce(nullif(o.extra_fields#>>'{pricing,discount_pct}','')::numeric,0)))/100) factor
   from public.order_items i join public.products p on p.id=i.product_id
   join public.orders o on o.id=i.order_id
   where i.order_id=p_order and i.line_total_usd>0 and i.crm_play_member_id is null
     and i.reward_grant_id is null and coalesce(i.crm_coupon_discount_usd,0)=0
     and coalesce(p.extra_fields->>'commercial_brand','vivo')='vivo'
     and not app_private.crm_is_delivery_product_v1(p.name,p.sku)
 ), net as (
   select id,round(sum(raw_cents*factor) over(order by id)) as balance from paid
 ), portions as (
   select id,balance,round(balance*400/eligible) as benefit from net
 ), cumulative as (
   select *,round(benefit/4) as advisor from portions
 ), per_item as (
   select id,balance-lag(balance,1,0) over w as net_cents,
     benefit-lag(benefit,1,0) over w as credit, advisor-lag(advisor,1,0) over w as share
   from cumulative window w as (order by id)
 )
 select jsonb_agg(jsonb_build_object('item',id,'ordinaryNet',net_cents,'credit',credit,
    'projectedNet',net_cents-credit,'advisor',share,'company',credit-share) order by id),
    sum(credit),sum(net_cents-credit) into lines,amount,projected
 from per_item having bool_and(credit between 0 and net_cents and share between 0 and credit)
    and sum(net_cents)=eligible and sum(share)=100;
 if amount is distinct from 400 or projected is distinct from eligible-400 or lines is null
    then raise exception 'La suma por producto no coincide con el mínimo.' using errcode='P6302';end if;
 return decision||jsonb_build_object('allocationCents',lines,'redeemable',false);
end $allocation$;
revoke all on function app_private.crm_b6_allocation_v1(bigint,bigint) from public,anon,authenticated,service_role;
commit;
