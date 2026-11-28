-- Reuse the existing order-authorized reader; settlement tables remain private.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $patch$
declare d text;anchor text;
begin
  d:=replace(pg_get_functiondef('public.save_delivered_order_prices_v1(bigint,timestamptz,uuid,jsonb,text)'::regprocedure),chr(13),'');
  anchor:='  select f.delivery_reference_date into v_date from public.get_order_financial_state(p_order_id,null,null) f;';
  if position(anchor in d)=0 then raise exception 'Delivered price financial reader changed';end if;
  execute replace(d,anchor,'  select f.delivery_reference_date into v_date from public.get_orders_financial_state(array[p_order_id],null,null) f;');
end;
$patch$;
commit;
