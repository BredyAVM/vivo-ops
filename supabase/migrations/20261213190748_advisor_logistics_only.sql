-- Delivery corrections never submit item rows, allocate benefits or recalculate money.
-- Keep the existing optimistic version and advisor -> Master review workflow.
create function app_private.advisor_edit_logistics_v1(
  p_order_id bigint, p_expected_last_modified_at timestamptz, p_patch jsonb
) returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  original public.orders%rowtype;
  modified timestamptz := statement_timestamp();
  extra jsonb;
  delivery jsonb;
  scheduled jsonb := p_patch->'schedule';
  clock24 text := scheduled->>'time_24';
  address text := nullif(btrim(p_patch->>'delivery_address'), '');
  recipient text := nullif(btrim(p_patch->>'receiver_name'), '');
  phone text := nullif(btrim(p_patch->>'receiver_phone'), '');
  note text := nullif(btrim(p_patch->>'notes'), '');
begin
  if actor is null or not coalesce(public.has_role('advisor'), false) then
    raise exception 'Se requiere una sesión de asesor.' using errcode='42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('order-edit:' || p_order_id::text, 0));
  select * into original from public.orders where id=p_order_id for update;
  if not found or original.attributed_advisor_id is distinct from actor then
    raise exception 'No puedes modificar esta orden.' using errcode='42501';
  end if;
  if original.status::text not in ('created','queued') then
    raise exception 'La orden ya entró a cocina y no puede modificarse.' using errcode='55000';
  end if;
  if original.last_modified_at is distinct from p_expected_last_modified_at
    or original.client_id is distinct from (p_patch->>'client_id')::bigint
    or original.fulfillment::text is distinct from p_patch->>'fulfillment' then
    raise exception 'La orden cambió. Vuelve a abrirla antes de guardar.' using errcode='40001';
  end if;
  if jsonb_typeof(p_patch) is distinct from 'object'
    or p_patch - array['client_id','fulfillment','schedule','delivery_address','gps_url','receiver_name','receiver_phone','notes','changes'] <> '{}'::jsonb
    or not (p_patch ?& array['delivery_address','gps_url','receiver_name','receiver_phone','notes'])
    or jsonb_typeof(p_patch->'changes') is distinct from 'array' then
    raise exception 'Esta edición solo admite datos de entrega.' using errcode='22023';
  end if;
  if coalesce(scheduled->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or coalesce(clock24,'') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    or jsonb_typeof(scheduled->'asap') is distinct from 'boolean' then
    raise exception 'Revisa la fecha y la hora de entrega.' using errcode='22023';
  end if;
  extra := coalesce(original.extra_fields, '{}'::jsonb);
  if original.fulfillment::text = 'delivery' then
    if address is null then
      raise exception 'La dirección es obligatoria para delivery.' using errcode='22023';
    end if;
    delivery := coalesce(nullif(extra->'delivery','null'::jsonb),'{}'::jsonb);
    extra := extra || jsonb_build_object('delivery', delivery || jsonb_build_object(
      'address', address, 'gps_url', nullif(btrim(p_patch->>'gps_url'), '')));
  else
    address := original.delivery_address;
  end if;
  extra := extra || jsonb_build_object(
    'schedule', coalesce(nullif(extra->'schedule','null'::jsonb),'{}'::jsonb) || jsonb_build_object(
      'date', (scheduled->>'date')::date, 'asap', scheduled->'asap',
      'time_24', clock24, 'time_12', to_char(clock24::time,'FMHH12:MI AM')),
    'receiver', coalesce(nullif(extra->'receiver','null'::jsonb),'{}'::jsonb)
      || jsonb_build_object('name', recipient, 'phone', phone),
    'note', note,
    'review', coalesce(nullif(extra->'review','null'::jsonb),'{}'::jsonb) || jsonb_build_object(
      'advisor_pending_change_details', p_patch->'changes',
      'advisor_pending_change_started_at', modified, 'advisor_pending_change_started_by', actor));
  update public.orders set
    status='created', delivery_address=address, receiver_name=recipient, receiver_phone=phone,
    notes=note, extra_fields=extra, queued_needs_reapproval=false,
    queued_last_modified_at=null, queued_last_modified_by=null,
    last_modified_at=modified, last_modified_by=actor
  where id=p_order_id;
  return jsonb_build_object('ok', true, 'last_modified_at', modified);
end;
$$;

create function public.advisor_edit_logistics_v1(
  p_order_id bigint, p_expected_last_modified_at timestamptz, p_patch jsonb
) returns jsonb language sql security invoker set search_path = ''
as $$ select app_private.advisor_edit_logistics_v1(p_order_id,p_expected_last_modified_at,p_patch) $$;

revoke all on function app_private.advisor_edit_logistics_v1(bigint,timestamptz,jsonb) from public, anon;
revoke all on function public.advisor_edit_logistics_v1(bigint,timestamptz,jsonb) from public, anon;
grant execute on function app_private.advisor_edit_logistics_v1(bigint,timestamptz,jsonb) to authenticated;
grant execute on function public.advisor_edit_logistics_v1(bigint,timestamptz,jsonb) to authenticated;
