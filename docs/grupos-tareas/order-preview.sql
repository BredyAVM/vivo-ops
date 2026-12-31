-- Read-only estimate. It cannot prepare a coupon, assign, lock or consume a benefit.
-- Both branches must pass the native certification and the locked check on save.
begin;
create function public.crm_b6_order_preview_v1(p_client bigint,p_advisor uuid,p_order bigint,p_basket jsonb)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='America/Caracas'
as $preview$
declare
 at_time timestamptz:=statement_timestamp();
 x record; previous record; facts record; held app_private.crm_b6_reservation_v1%rowtype;
 base jsonb; refusal jsonb; units jsonb:=p_basket->'items'; net numeric; pct numeric; rate numeric;
 seen int:=0; cut timestamptz; first_day date; chosen jsonb; sel jsonb; graph jsonb;
 root jsonb; burger jsonb; plain jsonb; regular text; drink numeric:=0; amount integer;
begin
 if auth.uid() is null or not exists(select from app_private.crm_b6_switch_v1 where enabled)
    or not exists(select from public.profiles p join public.user_roles r on r.user_id=p.id
       where p.id=auth.uid() and p.is_active and (r.role in ('admin','master')
        or (r.role='advisor' and p.id=p_advisor)))
    or not exists(select from public.profiles p join public.user_roles r on r.user_id=p.id
       where p.id=p_advisor and p.is_active and r.role='advisor')
    or (p_order is not null and not exists(select from public.orders o where o.id=p_order
        and o.client_id=p_client and o.attributed_advisor_id=p_advisor and o.source::text='advisor'
        and o.status::text in ('created','queued','confirmed')))
 then return null;end if;

 select m.id mid, gp.brand, g->'menuOffer' menu, (to_jsonb(c)->>'generated_at')::timestamptz cut_at,
   case when gp.brand='vivo' then g#>>'{cheque,kind}' else g#>>'{menuOffer,arm}' end kind
 into strict x
 from public.crm_play_members m
 join public.clients cl on cl.id=m.client_id and cl.is_active and cl.primary_advisor_id=m.advisor_id_snapshot
 join app_private.crm_b6_play_v1 gp on gp.play_id=m.play_id and gp.kind='benefit'
 join public.crm_plays p on p.id=gp.play_id and p.status='active'
 join app_private.crm_b6_batch_v1 b on b.draft=gp.draft
 join app_private.crm_group_history_v1 h on (h.id,h.version)=(b.draft,b.revision) and h.op='save'
 join app_private.crm_group_cuts_v1 c on c.cut_id=h.cut_id
 join lateral jsonb_array_elements(h.plan->'groups') g on g->>'id'=gp.group_key and g->>'kind'='benefit'
 where m.client_id=p_client and m.advisor_id_snapshot=p_advisor
   and p.rules_snapshot @> jsonb_build_object('b6',true,'b6_brand',gp.brand,'b6_contact_only',false)
   and m.workflow_status not in ('removed','closed','not_applicable','not_interested')
   and at_time>=p.starts_at and at_time<p.ends_at
   and cl.advisor_assignment_updated_at<case when gp.brand='vivo' then (to_jsonb(c)->>'generated_at')::timestamptz
         else least(m.created_at,m.eligible_at) end
   and ((gp.brand='vivo' and g#>>'{cheque,kind}' in ('new_client','reconnect')
      and g->'cheque'=jsonb_build_object('version',1,'valueCents',400,'minimumCents',1500,'kind',p.rules_snapshot->>'play_type'))
     or (gp.brand='muerdeme' and g#>>'{menuOffer,arm}' in ('A','B') and m.benefit_status='available'))
   and exists(select from app_private.crm_b6_queue_v1(gp.draft) q where q.group_key=gp.group_key and q.brand=gp.brand
       and q.advisor=p_advisor and q.client=p_client and q.step='launched');
 select * into held from app_private.crm_b6_reservation_v1 where member_id=x.mid and state<>'superseded';
 if found and not (held.state='reserved' and p_order is not null and held.order_id=p_order)
    and not (held.state='cancelled' and held.recovery_ref is not null and app_private.crm_b6_clean_cancellation_v1(held))
 then return null;end if;
 base:=jsonb_build_object('memberId',x.mid,'kind',x.kind,'existing',coalesce(held.order_id=p_order,false));
 refusal:=base||jsonb_build_object('reason','Revisa la compra y las condiciones del beneficio.');
 rate:=(p_basket->>'rate')::numeric;pct:=coalesce((p_basket->>'pct')::numeric,0);
 if rate is null or not (rate>0 and rate<'Infinity'::numeric) or pct not between 0 and 100
   or coalesce((p_basket->>'tax')::numeric,0)<>0 or coalesce((p_basket->>'fund')::numeric,0)<>0
   or jsonb_typeof(units) is distinct from 'array' or jsonb_array_length(units) not between 1 and 200
   or exists(select from jsonb_array_elements(units) i where i->'other' is distinct from 'false'::jsonb
      or (i->>'qty')::numeric<=0 or (i->>'usd')::numeric<0)
 then return refusal;end if;
 if x.brand='vivo' then
   cut:=x.cut_at;
   if cut is null then return refusal;end if;
   if x.kind='new_client' and exists(select from public.commercial_vivo_order_facts f where f.client_id=p_client
      and f.fact_origin<>'live' and f.event_kind='purchase' and f.net_total_usd>0) then return refusal;end if;
   for previous in select o.id from public.orders o where o.client_id=p_client and o.id is distinct from p_order
      and o.status::text<>'cancelled' and (x.kind='new_client' or o.created_at>=cut or o.status::text<>'delivered'
       or exists(select from public.order_events e where e.order_id=o.id and e.event='delivered' and e.created_at>=cut)
       or exists(select from public.money_movements mm where mm.order_id=o.id and mm.confirmed_at>=cut))
   loop
     select * into strict facts from app_private.crm_b6_cheque_facts_v1(previous.id);
     if facts.problem is not null then return refusal;end if;
     continue when facts.base_cents=0;
     if facts.verified_at is null or facts.verified_at>=cut then return refusal;end if;
     seen:=seen+1;
     if x.kind='new_client' and at_time>=facts.verified_at+interval '336 hours' then return refusal;end if;
   end loop;
   if x.kind='new_client' and seen<>1 then return refusal;end if;
   select sum((i->>'usd')::numeric) into net from jsonb_array_elements(units) i
     join public.products pr on pr.id=(i->>'product')::bigint
     where coalesce(pr.extra_fields->>'commercial_brand','vivo')='vivo' and pr.type::text<>'gambit'
       and not app_private.crm_is_delivery_product_v1(pr.name,pr.sku);
   if coalesce(net-round(net*pct/100,2),0)<15 then
     return base||jsonb_build_object('reason','Se necesitan USD 15 de producto VIVO neto, sin envío ni regalos.');
   end if;
   amount:=400;
 else
   first_day:=(x.menu->>'weekStartsOn')::date;
   if pct<>0 or at_time::date not between first_day and first_day+3
      or at_time::time not between time '17:00' and time '21:00'
      or coalesce(p_basket->>'time','') !~ '^((17|18|19|20):[0-5][0-9]|21:00)$'
      or not exists(select from generate_series(0,3) d where first_day+d>=at_time::date
        and p_basket->>'date'=to_char(first_day+d,'YYYY-MM-DD')
        and ((p_basket->>'asap')::boolean is false or first_day+d=at_time::date))
   then return base||jsonb_build_object('reason','Revisa la fecha y la hora de la semana asignada.');end if;
   if exists(select from app_private.muerdeme_tasting_uses u where u.client_id=p_client and u.status in ('reserved','used'))
      or exists(select from public.orders o join public.order_items i on i.order_id=o.id
        left join public.products p on p.id=i.product_id
        left join app_private.muerdeme_inventory_certificates mc on mc.order_id=o.id and mc.order_item_id=i.id
        where o.client_id=p_client and o.id is distinct from p_order and o.status::text<>'cancelled'
          and (p.id is null or mc.id is not null or p.extra_fields->>'commercial_brand'='muerdeme'))
   then return refusal;end if;
   select i into strict chosen from jsonb_array_elements(units) i where (i->>'qty')::numeric=1
     and exists(select from jsonb_array_elements(x.menu->'burgers') v
       join app_private.muerdeme_menu_revisions mr on mr.entry_id::text=v->>'entryId'
         and to_jsonb(mr.revision)=v->'revision'
       cross join lateral jsonb_array_elements(mr.document->'variants') mv
       where v->>'entryId'=i#>>'{selection,entryId}' and v->'productId'=i->'product'
         and mv->>'key'=i#>>'{selection,variantKey}'
         and ((x.kind='A' and mv#>>'{burger,pattyCount}'='2' and mv#>'{burger,includedFries}'='null'::jsonb)
           or (x.kind='B' and mv#>>'{burger,includedFries,quantity}'='1')));
   sel:=chosen->'selection';
   if sel ? 'tastingAdvisorId' or sel->'friesUpgrade' is distinct from 'null'::jsonb
     or sel->'slots' is distinct from '[]'::jsonb then return refusal;end if;
   graph:=public.muerdeme_order_menu_graph_v1((sel->>'entryId')::uuid);
   root:=app_private.muerdeme_order_resolve_v1(graph,sel,'burger');
   burger:=root#>'{variant,burger}';
   if (public.muerdeme_order_quote_v1(sel,chosen->'revisions')->>'unitUsd')::numeric is distinct from (chosen->>'usd')::numeric
     or (x.kind='A' and (burger->'pattyCount'<>'2'::jsonb or burger->'includedFries'<>'null'::jsonb))
   then return refusal;end if;
   if x.kind='B' then
     if burger#>>'{includedFries,quantity}' is distinct from '1' then return refusal;end if;
     select min((i->>'usd')::numeric) into drink from jsonb_array_elements(units) i where i->>'product'='222' and (i->>'qty')::numeric=1;
     if coalesce(drink,0)<=0 then return base||jsonb_build_object('reason','Añade la Coca-Cola bombita de 355 ml como una unidad separada.');end if;
   end if;
   select v->>'key' into strict regular from jsonb_array_elements(root#>'{entry,document,variants}') v
      where v#>'{burger,includedFries}'='null'::jsonb and (v#>>'{burger,pattyCount}')::int=
          case when x.kind='A' then 1 else (burger->>'pattyCount')::int end;
   plain:=jsonb_set(sel,'{variantKey}',to_jsonb(regular));
   amount:=round(100*((chosen->>'usd')::numeric+drink-
     (public.muerdeme_order_quote_v1(plain,app_private.muerdeme_order_unit_v1(plain,graph,'')->'revisions')->>'unitUsd')::numeric));
   base:=base||jsonb_build_object('entryId',sel->>'entryId','variantKey',sel->>'variantKey');
 end if;
 if amount is null or amount<=0 then return refusal;end if;
 return base||jsonb_build_object('creditCents',amount,'creditBsCents',round(rate*amount));
exception when no_data_found or too_many_rows then return refusal;
end $preview$;
revoke all on function public.crm_b6_order_preview_v1(bigint,uuid,bigint,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.crm_b6_order_preview_v1(bigint,uuid,bigint,jsonb) to authenticated;
commit;
