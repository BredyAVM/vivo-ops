-- B4. Administration only. One count per participation, one use per participation and order.
-- B2 describes the current conversation. B4 records the advisor's explicit actions.
create function app_private.crm_b4_statistics_v1(p_play_id bigint) returns jsonb
language plpgsql stable security definer set search_path='' as $stats$
declare result jsonb;
begin
 if auth.uid() is null or not exists (select from public.profiles p join public.user_roles u on u.user_id=p.id
   where p.is_active and p.id=auth.uid() and u.role::text='admin')
   or not exists(select from app_private.crm_b4_switch_v1 where enabled)
   or not exists(select from public.crm_plays where id=p_play_id and status in ('active','paused','closed'))
 then return null;end if;
 with audience as materialized (
   select m.id mid,m.client_id,w.created_at coverage,w.advisor,h.step,h.at_time launched
   from public.crm_play_members m
   left join app_private.crm_b4_work_v1 w on w.mid=m.id and not w.contact_only
   left join lateral (
    select step,at_time from app_private.crm_b4_history_v1
    where mid=w.mid and actor=w.advisor and step in ('launched','clear_launch')
    order by rev desc limit 1
   ) h on true
   where m.play_id=p_play_id
 ), uses as (
   select a.mid,r.order_id,min(coalesce(r.reserved_at,r.created_at)) reserved,
      min(r.redeemed_at) delivered,
      bool_and(coalesce(coalesce(p.extra_fields->>'commercial_brand','vivo')='vivo'
        and not exists(select from app_private.commercial_product_brands b
          where b.product_id=p.id and b.brand_code<>'vivo'),false)) brand_ok
   from audience a join public.crm_play_redemptions r on r.play_member_id=a.mid and r.status='redeemed'
   join public.order_items i on i.id=r.order_item_id and i.order_id=r.order_id and i.product_id=r.product_id
     and i.qty>0 and (i.crm_play_member_id is null or i.crm_play_member_id=r.play_member_id)
   join public.products p on p.id=i.product_id
   group by a.mid,r.order_id
 ), classified as (
   select case
    when a.coverage is null or a.coverage>=o.created_at then 'outside'
    when not u.brand_ok or u.delivered is null or u.reserved is null or u.reserved<o.created_at
     or u.delivered<u.reserved or o.created_at is null or a.advisor is distinct from o.attributed_advisor_id
     or c.order_id is null or c.advisor_id is distinct from a.advisor or c.client_id is distinct from a.client_id
     or (c.contact_brand is not null and c.contact_brand<>'vivo')
     or (c.contact_ref is not null and (e.occurred_at is null or e.occurred_at>o.created_at or e.occurred_at<=a.coverage))
     then 'unknown'
    when a.step='launched' and a.launched>=a.coverage and a.launched<o.created_at and a.launched<u.reserved
      and (c.initiator='advisor' or (e.occurred_at is not null and a.launched<e.occurred_at)) then 'prior'
    when a.step is not null or c.initiator<>'client' then 'unknown'
    when c.team='advisor' and c.source='declared' then 'declared'
    when c.team='master' and c.source='automatic' then 'automatic'
    else 'unknown' end category
   from uses u join audience a on a.mid=u.mid
   join public.orders o on o.id=u.order_id and o.status::text='delivered' and o.client_id=a.client_id
   left join app_private.order_first_contact_v1 c on c.order_id=o.id
   left join app_private.contact_events_v1 e on e.reference=c.contact_ref and e.brand='vivo'
     and e.actor=c.actor_id and e.client_id=a.client_id
   where c.team is distinct from 'counter' and not (coalesce(o.extra_fields,'{}'::jsonb) ? 'counter')
 )
 select jsonb_build_object('play',p_play_id,
   'assigned',(select count(*) from audience where coverage is not null),
   'confirmed',(select count(*) from audience where step='launched' and launched>=coverage),
   'corrected',(select count(*) from audience where step='clear_launch'),
   'total',count(*),'prior',count(*) filter(where category='prior'),
   'declared',count(*) filter(where category='declared'),'automatic',count(*) filter(where category='automatic'),
   'unknown',count(*) filter(where category='unknown'),'outside',count(*) filter(where category='outside'))
 into result from classified;
 return result;
end $stats$;
create function public.crm_b4_statistics_v1(p_play_id bigint) returns jsonb
language sql stable security invoker set search_path='' as 'select app_private.crm_b4_statistics_v1(p_play_id)';
revoke all on function app_private.crm_b4_statistics_v1(bigint),public.crm_b4_statistics_v1(bigint) from public,anon,authenticated,service_role;
grant execute on function app_private.crm_b4_statistics_v1(bigint),public.crm_b4_statistics_v1(bigint) to authenticated;
