-- Synthetic rows only; run after the migration inside a transaction and finish with ROLLBACK.
select set_config('request.jwt.claim.sub',(select r.user_id::text from public.user_roles r join public.profiles p on p.id=r.user_id where r.role='admin' and p.is_active limit 1),true);
insert into public.products(id,sku,name,type,is_active,source_price_currency,source_price_amount,base_price_usd,internal_rider_pay_usd,inventory_policy,inventory_enabled,is_inventory_item,units_per_service)
values
 (9000000511,'DEL_V2_1','Delivery 1','product',true,'USD',2,2,1,'none',false,false,0),
 (9000000512,'DEL_V2_2','Delivery 2','product',true,'USD',3,3,1.5,'none',false,false,0),
 (9000000513,'DEL_V2_3','Delivery 3','product',true,'USD',4,4,2,'none',false,false,0),
 (9000000514,'DEL_V2_4','Delivery 4','product',true,'USD',5,5,2.5,'none',false,false,0),
 (9000000515,'DEL_V2_5','Delivery 5 por km','product',true,'USD',1.25,1.25,0.75,'none',false,false,0);
insert into public.orders(id,order_number,source,fulfillment,status,extra_fields)
values(9000000511,'ROLLBACK-DISTANCE-OLD','master','delivery','confirmed','{"delivery":{},"pricing":{"fx_rate":800}}'),
 (9000000512,'ROLLBACK-DISTANCE-NEW','master','delivery','confirmed','{"delivery":{},"pricing":{"fx_rate":800}}'),
 (9000000513,'ROLLBACK-DISTANCE-FIXED','master','delivery','confirmed','{"delivery":{},"pricing":{"fx_rate":800}}');
insert into public.order_items(order_id,product_id,qty,product_name_snapshot,sku_snapshot,pricing_origin_currency,pricing_origin_amount,unit_price_usd_snapshot)
values(9000000511,70,1,'Historical delivery','DEL_Z1','USD',2.5,2.5),
 (9000000512,9000000515,12.35,'Delivery 5 por km','DEL_V2_5','USD',1.25,1.25),
 (9000000513,9000000511,1,'Delivery 1','DEL_V2_1','USD',2,2);
set constraints all immediate;
do $test$
declare r jsonb; failed boolean; rider uuid; old_snapshot jsonb;
begin
 assert (select count(*)=1 and max(qty)=12.35 and max(line_total_usd)=15.44 from public.order_items where order_id=9000000512),'whole decimal route billed once';
 assert (select line_total_usd=2.5 from public.order_items where order_id=9000000511),'legacy quote untouched';
 failed:=false;
 begin update public.order_items set qty=11 where order_id=9000000512;
 exception when invalid_parameter_value then failed:=true; end;
 assert failed,'distance <=11 rejected';
 failed:=false;
 begin update public.order_items set qty=2 where order_id=9000000513;
 exception when invalid_parameter_value then failed:=true; end;
 assert failed,'fixed tariff cannot be multiplied';
 failed:=false;
 begin insert into public.order_items(order_id,product_id,qty,product_name_snapshot,sku_snapshot,unit_price_usd_snapshot)
   values(9000000512,9000000511,1,'Delivery 1','DEL_V2_1',2);
 exception when check_violation then failed:=true; end;
 assert failed,'duplicate delivery rejected';
 failed:=false;
 begin update public.orders set fulfillment='pickup' where id=9000000512;
 -- Validation is item-scoped. Trigger it on a no-op quantity save as in the editor.
 update public.order_items set qty=qty where order_id=9000000512;
 exception when check_violation then failed:=true; end;
 assert failed,'new distance service requires delivery';
 select o.internal_driver_user_id into strict rider from public.orders o join public.profiles p on p.id=o.internal_driver_user_id
   where o.delivery_mode='internal' and p.is_active order by o.id desc limit 1;
 r:=public.assign_delivery_with_cost_v1(9000000512,'internal',rider,null,null,null,null);
 assert (r->>'cost_usd')::numeric=9.26 and (r->>'distance_km')::numeric=12.35,'automatic internal cost and distance saved';
 old_snapshot:=r;
 update public.products set internal_rider_pay_usd=1.1 where id=9000000515;
 r:=public.delivery_service_cost_v1(9000000512);
 assert (r->>'stored')::numeric=9.26,'later catalog change does not rewrite stored cost';
 assert (select extra_fields->'delivery'->'cost_snapshot'=old_snapshot from public.orders where id=9000000512),'snapshot unchanged';
 assert not has_function_privilege('anon','app_private.delivery_quantity_guard_v2()','execute'),'no anonymous guard endpoint';
 assert not has_function_privilege('anon','app_private.delivery_single_trip_guard_v2()','execute'),'no anonymous privileged endpoint';
end $test$;
select jsonb_build_object('tests','passed','distance_km',12.35,'deliveries',1,'rollback',true) as verification;
