-- B6 · read only, no backfill. One reference to a closed release. A 100%
-- control cohort has no operational play, so the exact locked pair is accepted.
begin;
set local lock_timeout='2s';
create function app_private.crm_b6_effectiveness_v1(
 p_play_id bigint default null,p_draft uuid default null,p_version integer default null)
returns jsonb language plpgsql stable security definer
set search_path='' set timezone='America/Caracas' as $monitor$
declare
 batch app_private.crm_b6_batch_v1%rowtype;
 cfg app_private.crm_group_history_v1%rowtype;
 scope text; cutoff timestamptz:=statement_timestamp(); anchor timestamptz; result jsonb;
begin
 if auth.uid() is null or not exists(
   select from public.profiles p join public.user_roles u on u.user_id=p.id
   where p.id=auth.uid() and p.is_active and u.role::text='admin')
 then raise exception 'Se requiere Administración' using errcode='42501';end if;
 if p_play_id is not null and p_draft is null and p_version is null then
   select b.* into batch from app_private.crm_b6_batch_v1 b
   join app_private.crm_b6_play_v1 x on x.draft=b.draft
   where x.play_id=p_play_id;
 elsif p_play_id is null and p_draft is not null and p_version is not null then
   select b.* into batch from app_private.crm_b6_batch_v1 b
   where b.draft=p_draft and b.revision=p_version;
 else return null;end if;
 if batch.draft is null then return null;end if;
 select * into strict cfg from app_private.crm_group_history_v1 h
 where h.id=batch.draft and h.version=batch.revision;
 select c.source#>>'{definition,brand}' into strict scope
 from app_private.crm_group_cuts_v1 c where c.cut_id=cfg.cut_id;
 if scope is null or scope not in ('vivo','muerdeme') or cfg.op<>'save'
    or exists(select from app_private.crm_b6_play_v1 x where x.draft=batch.draft and x.brand<>scope)
 then return null;end if;
 -- Calendar days in Caracas. Do not count a purchase initiated before
 -- allocation, even if a scheduled delivery lands inside a later window.
 anchor:=greatest(batch.first_day::timestamptz,batch.locked_at);
 with arms as materialized (
   select g->>'id' k,g->>'name' label,g->>'kind' kind,ord
   from jsonb_array_elements(cfg.plan->'groups') with ordinality as items(g,ord)
 ), cohort as materialized (
   select a->>'groupId' k,(a->>'clientId')::bigint cid
   from jsonb_array_elements(cfg.assignments) a
 ), members as materialized (
   select c.*,g.kind,m.id mid,w.mid coverage,
     case when h.step in ('contact','launched') then h.at_time end managed_at
   from cohort c join arms g using(k)
   left join app_private.crm_b6_play_v1 x on x.draft=batch.draft and x.group_key=g.k and x.kind=g.kind
   left join public.crm_play_members m on m.play_id=x.play_id and m.client_id=c.cid
   left join app_private.crm_b4_work_v1 w on w.mid=m.id
   left join lateral (
     select z.at_time,z.step from app_private.crm_b4_history_v1 z
     where z.mid=w.mid and z.actor=w.advisor and z.at_time<=cutoff and
       ((g.kind='contact' and z.step in ('contact','clear_contact'))
        or (g.kind='benefit' and z.step in ('launched','clear_launch')))
     order by z.rev desc limit 1
   ) h on true
 ), horizons as (
   select days,(batch.first_day+days)::timestamptz stop from (values (30),(60),(90),(180)) d(days)
 ), uses as materialized (
   -- Existing read-only receipt verifier, including undigested reservations.
   select a.cid,app_private.crm_b6_delivered_at_v1(r) as used_at
   from members a join app_private.crm_b6_reservation_v1 r on r.member_id=a.mid and r.client_id=a.cid
   where r.brand=scope and r.state in ('reserved','delivered') and a.kind='benefit'
   union all
   select a.cid,min(r.redeemed_at)
   from members a join public.crm_play_redemptions r on r.play_member_id=a.mid and r.status='redeemed'
   join public.orders o on o.id=r.order_id and o.client_id=a.cid and o.status::text='delivered'
   join public.order_items i on i.id=r.order_item_id and i.order_id=r.order_id and i.product_id=r.product_id and i.qty>0
   join public.products p on p.id=i.product_id
   where a.kind='benefit' and coalesce(p.extra_fields->>'commercial_brand','vivo')=scope
   group by a.cid,r.order_id
 ), candidates as materialized (
   select c.k,c.cid,o.id,o.total_usd,o.created_at,ev.delivered,ev.n,
     case when scope='vivo' then
       app_private.crm_paid_products_subtotal_v1(o.id)>0 and lines.vivo
     else lines.burger end positive,
     lines.unresolved
   from cohort c join public.orders o on o.client_id=c.cid
   cross join lateral (
     select max(e.created_at) delivered,count(*) n from public.order_events e
     where e.order_id=o.id and e.event='delivered'
   ) ev
   cross join lateral (
     select
       bool_or(coalesce(p.extra_fields->>'commercial_brand','vivo')='vivo' and i.line_total_usd>0
         and i.crm_play_member_id is null and i.reward_grant_id is null and p.type::text<>'gambit'
         and not app_private.crm_is_delivery_product_v1(p.name,p.sku)
         and not exists(select from app_private.crm_b6_reservation_v1 rb
           where rb.order_id=o.id and rb.brand='muerdeme' and rb.evidence->>'bottleItem'=i.id::text)) vivo,
       bool_or(i.line_total_usd>0 and i.crm_play_member_id is null and i.reward_grant_id is null
         and mc.snapshot->'kitchen' @> '[{"kind":"burger"}]'
         and not (mc.quote->'selection' ? 'tastingAdvisorId')) burger,
       count(*)=0 or bool_or(p.id is null or i.line_total_usd is null
         or coalesce(p.extra_fields->>'commercial_brand','vivo') not in ('vivo','muerdeme')
         or (scope='muerdeme' and (mc.order_item_id is not null or p.extra_fields->>'commercial_brand'='muerdeme')
           and (mc.snapshot->>'status' is distinct from 'ready'
           or jsonb_typeof(mc.snapshot->'kitchen') is distinct from 'array'
           or jsonb_typeof(mc.quote->'selection') is distinct from 'object'))) unresolved
     from public.order_items i left join public.products p on p.id=i.product_id
     left join app_private.muerdeme_inventory_certificates mc on scope='muerdeme'
       and mc.order_item_id=i.id and mc.order_id=i.order_id
     where i.order_id=o.id
   ) lines
   where o.status::text='delivered' and o.total_usd>0 and o.created_at>=anchor
     and o.created_at<=cutoff and o.created_at<(batch.first_day+180)::timestamptz
 ), sales as materialized (
   -- Once per potential order, not per line or window. No writes or sync.
   select c.*,case
     when c.unresolved or c.n<>1 or c.delivered is null or c.delivered<c.created_at or c.delivered>cutoff
       or f.total_usd is distinct from c.total_usd or f.order_status is distinct from 'delivered'
       or f.voided_movements_count is distinct from 0 or f.pending_reports_count is distinct from 0
       or exists(select from public.order_balance_adjustments_v1 ba where ba.order_id=c.id)
       or exists(select from public.money_movements mm where mm.order_id=c.id
         and mm.direction::text='outflow')
     then null
     when f.payment_status='paid' and f.confirmed_paid_usd=c.total_usd and f.pending_usd=0 then true
     when f.payment_status in ('partial','unpaid') then false else null end paid
   from candidates c left join lateral public.get_order_financial_state(c.id) f on f.order_id=c.id
   where (c.positive or c.unresolved) and (c.delivered is null or c.delivered<(batch.first_day+180)::timestamptz)
 ), per_customer as (
   select s.k,h.days,s.cid,count(distinct s.id) filter(where s.paid) orders,
     bool_or(s.paid is null) ambiguous
   from sales s join horizons h on coalesce(s.delivered,s.created_at)<h.stop
   group by s.k,h.days,s.cid
 ), purchases as (
   select k,days,count(*) filter(where orders>0) buyers,count(*) filter(where orders>=2) repeat_buyers,
     sum(orders) orders,bool_or(ambiguous) ambiguous
   from per_customer group by k,days
 ), counts as (
   select g.k,h.days,h.stop,count(m.cid) assigned,
     count(m.cid) filter(where m.managed_at>=anchor and m.managed_at<h.stop) managed,
     count(m.cid) filter(where exists(select from uses u where u.cid=m.cid and u.used_at>=anchor
       and u.used_at<h.stop and u.used_at<=cutoff)) redeemed,
     bool_or(m.cid is not null and g.kind<>'control' and m.coverage is null) missing
   from arms g cross join horizons h left join members m on m.k=g.k
   group by g.k,h.days,h.stop
 ), summary as (
   select t.k,max(t.assigned) assigned,jsonb_agg(jsonb_build_object(
     'days',t.days,'mature',t.stop<=cutoff,
     'managed',case when cutoff>=anchor and not t.missing then t.managed end,
     'redeemed',case when cutoff>=anchor and not t.missing then t.redeemed end,
     'buyers',case when cutoff>=anchor and p.ambiguous is not true then coalesce(p.buyers,0) end,
     'repeatBuyers',case when cutoff>=anchor and p.ambiguous is not true then coalesce(p.repeat_buyers,0) end,
     'orders',case when cutoff>=anchor and p.ambiguous is not true then coalesce(p.orders,0) end
   ) order by t.days) windows
   from counts t left join purchases p using(k,days) group by t.k
 )
 select jsonb_build_object('brand',scope,'start',batch.first_day,'asOf',cutoff::date,
   'groups',jsonb_agg(jsonb_build_object('id',g.k,'label',g.label,'kind',g.kind,
    'assigned',s.assigned,'windows',s.windows) order by g.ord))
 into result from arms g join summary s using(k);
 return result;
end $monitor$;

create function public.crm_b6_effectiveness_v1(
 p_play_id bigint default null,p_draft uuid default null,p_version integer default null)
returns jsonb language sql stable security invoker set search_path=''
as 'select app_private.crm_b6_effectiveness_v1(p_play_id,p_draft,p_version)';
revoke all on function public.crm_b6_effectiveness_v1(bigint,uuid,integer),
 app_private.crm_b6_effectiveness_v1(bigint,uuid,integer) from public,anon,authenticated,service_role;
grant execute on function public.crm_b6_effectiveness_v1(bigint,uuid,integer),
 app_private.crm_b6_effectiveness_v1(bigint,uuid,integer) to authenticated;
commit;
