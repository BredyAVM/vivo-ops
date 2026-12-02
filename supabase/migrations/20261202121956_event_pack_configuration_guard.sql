-- Validate the final physical composition before publishing a new event order.
-- Existing orders, accepted budgets, prices and commission closures are untouched.
do $migration$
declare source text; next_source text;
begin
  select pg_get_functiondef('public.convert_event_budget_atomic_v1(bigint)'::regprocedure) into source;
  source:=replace(source,E'\r','');
  if strpos(source,'event_pack_configuration_guard_v1')>0 then return; end if;
  if strpos(source,'  for entry in select value from jsonb_array_elements(ev->''components'') loop')=0
    or strpos(source,'  insert into public.order_timeline_events(order_id,order_number,event_type,event_group,title,message,severity,actor_user_id,payload)')=0 then
    raise exception 'Event conversion changed; review migration before applying.';
  end if;
  next_source:=replace(source,
    '  for entry in select value from jsonb_array_elements(ev->''components'') loop',
    $header$
  -- Logical pack labels are informational; stock is resolved exclusively from physical components.
  if jsonb_typeof(ev->'configured_components')='array' then
    for entry in select value from jsonb_array_elements(ev->'configured_components')
      where jsonb_typeof(value->'selections')='array' loop
      details:=details||format(E'%s %s (por paquete: %s)\n',
        entry->>'qty',regexp_replace(entry->>'product_name',E'[\r\n]',' ','g'),
        (select string_agg(format('%s %s',x->>'qty',regexp_replace(x->>'product_name',E'[\r\n]',' ','g')),' + ')
         from jsonb_array_elements(entry->'selections')x));
    end loop;
  end if;
  for entry in select value from jsonb_array_elements(ev->'components') loop$header$);
  next_source:=replace(next_source,
    '  insert into public.order_timeline_events(order_id,order_number,event_type,event_group,title,message,severity,actor_user_id,payload)',
    $guard$
  -- event_pack_configuration_guard_v1: same role-checked resolver used by approval, without stock writes.
  begin
    perform public.inventory_preview_order_sale_v1(oid);
  exception when others then
    raise exception 'Revisa la composición del evento antes de convertirlo. Configura las piezas de cada paquete. Detalle: %',sqlerrm using errcode='22023';
  end;
  insert into public.order_timeline_events(order_id,order_number,event_type,event_group,title,message,severity,actor_user_id,payload)$guard$);
  if next_source=source then raise exception 'Event composition guard was not installed.'; end if;
  execute next_source;
end $migration$;

