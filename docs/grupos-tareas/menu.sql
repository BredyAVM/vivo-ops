-- B6 / MD01–05. Private, read-only precondition for a future trusted order
-- transaction. No bypass of P6103, no activation, grants, price changes or
-- reservation. Never rely on a browser quote, requested group or supplied date.
begin;
create function app_private.crm_b6_menu_quote_v1(
 p_member bigint,p_order bigint,p_certificate uuid,p_bottle_item bigint default null)
returns jsonb language plpgsql stable security invoker set search_path='' set timezone='America/Caracas'
as $menu$
declare
 at_time timestamptz:=clock_timestamp();
 bind record; cfg jsonb; arm text; first_day date; week_day date;
 cert record; sel jsonb; graph jsonb; root jsonb; burger jsonb; fries jsonb; bottle record;
 base_key text; plain jsonb; revisions jsonb; base_quote jsonb; food numeric; drink numeric:=0;
begin
 -- A future wrapper must check ownership in the same transaction, after the
 -- configured line has its menu certificate and before committing any total.
 select m.client_id,m.advisor_id_snapshot,m.benefit_status,g as treatment,
        o.extra_fields as terms,nullif(o.extra_fields#>>'{schedule,date}','')::date as delivery_date,o.status::text as order_status,
        p.starts_at,p.ends_at
 into strict bind
 from public.crm_play_members m
 join app_private.crm_b6_play_v1 x on x.play_id=m.play_id and x.brand='muerdeme' and x.kind='benefit'
 join public.crm_plays p on p.id=m.play_id and p.status='active'
   and p.rules_snapshot @> '{"b6":true,"b6_brand":"muerdeme","b6_contact_only":false}'
 join app_private.crm_b6_batch_v1 b on b.draft=x.draft
 join app_private.crm_group_history_v1 h on (h.id,h.version)=(b.draft,b.revision) and h.op='save'
 join app_private.crm_group_cuts_v1 c on c.cut_id=h.cut_id and c.source#>>'{definition,brand}'='muerdeme'
   and (c.source->>'starts_at')::timestamptz=p.starts_at and (c.source->>'ends_at')::timestamptz=p.ends_at
 join lateral jsonb_array_elements(h.plan->'groups') g on g->>'id'=x.group_key and g->>'kind'='benefit'
 join lateral app_private.crm_b6_queue_v1(x.draft) q on q.group_key=x.group_key and q.client=m.client_id
   and q.advisor=m.advisor_id_snapshot and q.brand=x.brand and q.step='launched'
 join public.orders o on o.id=p_order and o.client_id=m.client_id and o.attributed_advisor_id=m.advisor_id_snapshot
 join public.clients cl on cl.id=m.client_id and cl.primary_advisor_id=m.advisor_id_snapshot and cl.is_active
 where m.id=p_member and m.workflow_status<>'removed' and o.source::text in ('advisor','master')
   and exists(select from app_private.crm_b6_switch_v1 where enabled)
   and exists(select from public.profiles f join public.user_roles r on r.user_id=f.id
     where f.id=auth.uid() and f.is_active and (r.role in ('master','admin')
       or (r.role='advisor' and f.id=m.advisor_id_snapshot and o.source::text='advisor')));
 cfg:=bind.treatment->'menuOffer';
 arm:=cfg->>'arm';
 first_day:=(cfg->>'weekStartsOn')::date;
 week_day:=at_time::date;
 if arm is null or arm not in ('A','B') or first_day is null
    or first_day not in (date '2027-01-07',date '2027-01-14',date '2027-01-21',date '2027-01-28')
    or first_day<bind.starts_at::date or first_day+time '21:00'+interval '3 days'>=bind.ends_at
    or jsonb_typeof(cfg->'burgers') is distinct from 'array'
    or jsonb_array_length(cfg->'burgers')<>4
    or nullif(bind.treatment->'coupon','null'::jsonb) is not null
    or nullif(bind.treatment->'cheque','null'::jsonb) is not null
    or bind.treatment->'benefits' is distinct from '[]'::jsonb
 then raise exception 'Falta la oferta de menú verificada para el grupo.' using errcode='P6201'; end if;
 if at_time<bind.starts_at or at_time>=bind.ends_at or week_day not between first_day and first_day+3
   or at_time::time not between time '17:00' and time '21:00'
   or (bind.delivery_date is not null and bind.delivery_date not between first_day and first_day+3)
 then raise exception 'Fuera del horario o de la semana asignada.' using errcode='P6202'; end if;
 -- Snapshot only. No application can be committed until a single-use link
 -- is persisted atomically by the native writer, including on retries/edits.
 if bind.order_status is null or bind.order_status not in ('created','queued','confirmed')
   or bind.benefit_status is distinct from 'available'
   or coalesce((bind.terms#>>'{pricing,discount_pct}')::numeric,0)<>0
   or coalesce((bind.terms#>>'{pricing,discount_amount_usd}')::numeric,0)<>0
   or exists(select from public.order_items i where i.order_id=p_order
     and (i.crm_play_member_id is not null or i.reward_grant_id is not null))
   or exists(select from public.crm_play_redemptions r
     join public.crm_play_members m on m.id=r.play_member_id
     join app_private.crm_b6_play_v1 x on x.play_id=m.play_id
     where m.client_id=bind.client_id and x.brand='muerdeme' and r.status in ('reserved','redeemed'))
 then raise exception 'Pedido incompatible, reserva o uso anterior.' using errcode='P6203'; end if;
 -- Only the MD history of this client. A prior open burger, uncertain menu
 -- line or tasting must not silently become a new paid first purchase.
 if exists(select from public.orders prior
   where prior.client_id=bind.client_id and prior.id<>p_order and prior.status::text is distinct from 'cancelled'
   and (app_private.muerdeme_order_has_burger_v1(prior.id)
     or exists(select from public.order_items i
        join public.products p on p.id=i.product_id
        left join app_private.muerdeme_inventory_certificates mc on mc.order_id=prior.id and mc.order_item_id=i.id
        where i.order_id=prior.id and p.extra_fields->>'commercial_brand'='muerdeme'
          and (mc.id is null or mc.snapshot->>'status' is distinct from 'ready'
            or mc.quote->'selection' ? 'tastingAdvisorId'))))
 then raise exception 'Revisar compra previa, degustación o pedido de Muérdeme pendiente.' using errcode='P6204'; end if;
 select c.quote,c.snapshot,i.product_id,i.line_total_usd into strict cert
 from app_private.muerdeme_inventory_certificates c join public.order_items i
   on i.order_id=c.order_id and i.id=c.order_item_id
 where c.id=p_certificate and c.order_id=p_order and c.snapshot->>'status'='ready'
    and i.qty=1 and i.admin_price_override_usd is null and i.override_unit_price_usd is null;
 sel:=cert.quote->'selection';
 if sel ? 'tastingAdvisorId' or sel->'friesUpgrade' is distinct from 'null'::jsonb
   or sel->'slots' is distinct from '[]'::jsonb
   or exists(select from app_private.muerdeme_inventory_certificates d
     where d.order_id=p_order and d.order_item_id is not null and d.quote->'selection' ? 'tastingAdvisorId')
 then raise exception 'No se permiten degustaciones, combos ni ampliaciones.' using errcode='P6205'; end if;
 graph:=public.muerdeme_order_menu_graph_v1((sel->>'entryId')::uuid);
 root:=app_private.muerdeme_order_resolve_v1(graph,sel,'burger');
 burger:=root#>'{variant,burger}';
 if graph->'salesEnabled' is distinct from 'true'::jsonb
   or btrim(root#>>'{entry,document,name}') not in ('Big Tasty','Cheeseburger','Muérdeme','Oklahoma')
   or (select count(distinct btrim(r.document->>'name')) from jsonb_array_elements(cfg->'burgers') v
     join app_private.muerdeme_menu_order_products l on l.entry_id::text=v->>'entryId' and to_jsonb(l.product_id)=v->'productId'
     join lateral (select revision,document from app_private.muerdeme_menu_revisions
       where entry_id=l.entry_id order by revision desc limit 1) r on to_jsonb(r.revision)=v->'revision'
     where r.document->>'kind'='burger' and r.document->'archived'='false'
       and btrim(r.document->>'name') in ('Big Tasty','Cheeseburger','Muérdeme','Oklahoma'))<>4
   or (root#>>'{entry,productId}')::bigint is distinct from cert.product_id
   or (select count(*) from jsonb_array_elements(cfg->'burgers') v
     where v->>'entryId'=sel->>'entryId' and v->'productId'=to_jsonb(cert.product_id)
       and v->'revision'=root#>'{entry,revision}')<>1
   or cert.quote is distinct from public.muerdeme_order_quote_v1(sel,cert.quote->'revisions')
   or cert.line_total_usd is distinct from (cert.quote->>'unitUsd')::numeric
   or not (cert.snapshot->'kitchen' @> '[{"kind":"burger","quantity":1}]')
 then raise exception 'La cotización o la revisión del menú no corresponde al grupo.' using errcode='P6206'; end if;
 if arm='A' then
   if p_bottle_item is not null or burger->'pattyCount' is distinct from '2'::jsonb
     or burger->'includedFries' is distinct from 'null'::jsonb
   then raise exception 'A requiere la doble del mismo sabor.' using errcode='P6207'; end if;
 else
   fries:=app_private.muerdeme_order_resolve_v1(graph,burger->'includedFries','fries');
   if burger#>'{includedFries,quantity}' is distinct from '1'::jsonb
     or not (cert.snapshot->'kitchen' @> '[{"kind":"fries","quantity":1}]')
     or fries#>>'{entry,productId}' is null
     or cert.quote->'revisions'->(fries#>>'{entry,entryId}') is distinct from fries#>'{entry,revision}'
   then raise exception 'B requiere una porción de papas y una bombita.' using errcode='P6208'; end if;
   select i.line_total_usd as amount,p.source_price_currency::text as currency,p.source_price_amount as price,
     nullif(bind.terms#>>'{pricing,fx_rate}','')::numeric as rate,
     app_private.muerdeme_vivo_drink_entry_v1(p.id) as menu_entry into strict bottle
   from public.order_items i join public.products p on p.id=i.product_id
   where i.id=p_bottle_item and i.order_id=p_order and p.id=222 and p.sku='COKE355ML'
     and i.qty=1 and i.admin_price_override_usd is null and i.override_unit_price_usd is null
     and i.pricing_origin_currency::text=p.source_price_currency::text and i.pricing_origin_amount=p.source_price_amount;
   if bottle.menu_entry->>'entryId' is distinct from 'vivo:222'
      or jsonb_array_length(bottle.menu_entry#>'{sharedStock,lines}') is distinct from 1
      or (bottle.menu_entry#>'{sharedStock,lines}') @> '[{"inventoryItemId":115,"quantity":1}]' is not true
      or bottle.rate is null or bottle.rate<=0 or bottle.amount is null or bottle.amount<=0
      or bottle.amount is distinct from (case bottle.currency when 'USD' then round(bottle.price,2)
         when 'VES' then round(round(bottle.price,2)/bottle.rate,2) end)
   then raise exception 'La bombita no coincide con el catálogo o su inventario.' using errcode='P6208'; end if;
   drink:=bottle.amount;
 end if;
 select v->>'key' into strict base_key from jsonb_array_elements(root#>'{entry,document,variants}') v
   where v#>'{burger,includedFries}'='null'::jsonb and (v#>>'{burger,pattyCount}')::int=
     case when arm='A' then 1 else (burger->>'pattyCount')::int end;
 plain:=jsonb_set(sel,'{variantKey}',to_jsonb(base_key));
 revisions:=app_private.muerdeme_order_unit_v1(plain,graph,'')->'revisions';
 base_quote:=public.muerdeme_order_quote_v1(plain,revisions);
 food:=cert.line_total_usd-(base_quote->>'unitUsd')::numeric;
 if food is null or food<=0 or food>=cert.line_total_usd or food<>round(food,2)
 then raise exception 'No se comprobó una diferencia positiva de menú.' using errcode='P6209'; end if;
 return jsonb_build_object('brand','muerdeme','arm',arm,'entryId',sel->>'entryId','revision',root#>'{entry,revision}',
   'configuredVariant',sel->>'variantKey','baseVariant',base_key,'burgerPaidUsd',base_quote->'unitUsd',
   'menuDifferenceUsd',food,'bottleDifferenceUsd',drink,'differenceUsd',food+drink,
   'redeemable',false,'reason','Falta registrar el uso y la diferencia en la misma transacción del pedido.');
exception when no_data_found or too_many_rows then
 raise exception 'No se pudo verificar el pedido, la oferta o el responsable.' using errcode='42501';
end $menu$;
revoke all on function app_private.crm_b6_menu_quote_v1(bigint,bigint,uuid,bigint)
 from public,anon,authenticated,service_role;
commit;
