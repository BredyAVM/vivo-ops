begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

-- Ops-only command. Keep the caller's JWT/RLS and the existing tasting guards;
-- a service-role update has no auth.uid() and cannot return a reserved tasting.
create function public.master_ops_return_to_advisor_v1(
  p_order_id bigint, p_reason text, p_recalculate_pricing boolean default false
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_order public.orders%rowtype;
  v_extra jsonb;
  v_rate numeric;
  v_event bigint;
  v_now timestamptz := now();
  v_actor uuid := auth.uid();
  v_reason text := btrim(p_reason);
  v_payload jsonb;
begin
  if v_actor is null or public.is_master_or_admin() is not true
    or not exists(select 1 from public.profiles where id=v_actor and is_active) then
    raise exception 'No autorizado.' using errcode='42501';
  end if;
  if p_order_id is null or p_order_id<=0 then
    raise exception 'La orden no es válida.' using errcode='22023';
  end if;
  if coalesce(v_reason,'')='' or length(v_reason)>1200 then
    raise exception 'Indica un motivo de devolución de hasta 1200 caracteres.' using errcode='22023';
  end if;
  select * into v_order from public.orders where id=p_order_id for update;
  if not found then
    raise exception 'No se encontró la orden.' using errcode='22023';
  end if;
  -- Never reopen a settled cancellation or send a dispatched order to an
  -- advisor's ordinary editor. Those need their formal correction flows.
  if v_order.status::text not in ('created','queued','confirmed','in_kitchen','ready') then
    raise exception 'La orden ya salió del local, fue entregada o cancelada; no puede devolverse al asesor.' using errcode='22023';
  end if;
  if v_order.attributed_advisor_id is null then
    raise exception 'La orden no tiene un asesor asignado al que devolverla.' using errcode='22023';
  end if;
  if v_order.status::text='created' and v_order.extra_fields#>>'{review,returned_to_advisor}'='true' then
    return jsonb_build_object('ok',true,'orderId',p_order_id,'replayed',true);
  end if;

  v_extra := coalesce(v_order.extra_fields,'{}');
  if coalesce(p_recalculate_pricing,false) then
    select rate_bs_per_usd into v_rate from public.exchange_rates
      where is_active order by effective_at desc limit 1;
    if v_rate is null or v_rate<=0 or v_rate::text in ('NaN','Infinity','-Infinity') then
      raise exception 'No hay una tasa activa válida para solicitar el recálculo.' using errcode='22023';
    end if;
    -- Request only; never reprice products, payments or the tasting here.
    v_extra := jsonb_set(v_extra,'{pricing}',coalesce(v_extra->'pricing','{}') || jsonb_build_object(
      'recalculation_required',true,'recalculation_requested_at',v_now,
      'recalculation_requested_by',v_actor,'recalculation_reason',v_reason,
      'recalculation_fx_rate',v_rate,'previous_fx_rate',v_extra#>'{pricing,fx_rate}'));
    v_extra := jsonb_set(v_extra,'{ui}',coalesce(v_extra->'ui','{}') || '{"recalculation_required":true}');
  end if;
  v_extra := jsonb_set(v_extra,'{review}',coalesce(v_extra->'review','{}') || jsonb_build_object(
    'returned_to_advisor',true,'returned_to_advisor_at',v_now,
    'returned_to_advisor_by',v_actor,'returned_to_advisor_reason',v_reason));
  -- Clearing an assignment also clears its own-transport subtype. This does
  -- not change the customer's delivery line or create any driver payment.
  if v_extra->'delivery' ? 'own_transport' then
    v_extra := jsonb_set(v_extra,'{delivery}',
      (v_extra->'delivery' - 'own_transport' - 'cost_snapshot') ||
      jsonb_build_object('cost_usd',null,'cost_source',null));
  end if;

  update public.orders set status='created', needs_reapproval=false,
    queued_needs_reapproval=false, queued_last_modified_at=null, queued_last_modified_by=null,
    sent_to_kitchen_at=null, sent_to_kitchen_by=null, eta_minutes=null,
    kitchen_started_at=null, kitchen_operator_id=null, ready_at=null,
    delivery_mode=null, internal_driver_user_id=null, external_partner_id=null,
    external_driver_name=null, external_driver_phone=null, external_reference=null,
    review_notes=v_reason, extra_fields=v_extra, last_modified_at=v_now, last_modified_by=v_actor
    where id=p_order_id;
  if not found then
    raise exception 'No se pudo devolver la orden. Actualiza e inténtalo nuevamente.' using errcode='42501';
  end if;

  v_payload := jsonb_build_object('reason',v_reason,'order_created_at',v_order.created_at,
    'previous_status',v_order.status,'recalculation_required',coalesce(p_recalculate_pricing,false),
    'recalculation_fx_rate',v_rate);
  insert into public.order_timeline_events(order_id,order_number,event_type,event_group,title,
    message,severity,actor_user_id,payload)
  values(p_order_id,v_order.order_number,'order_returned_to_review','approval',
    'Pedido devuelto: corrección requerida','El pedido fue devuelto y requiere corrección.',
    'warning',v_actor,v_payload) returning id into v_event;
  insert into public.order_timeline_event_recipients(event_id,target_role,requires_action)
    values(v_event,'master',false);
  insert into public.order_timeline_event_recipients(event_id,target_user_id,requires_action)
    values(v_event,v_order.attributed_advisor_id,true);
  if v_order.status::text in ('confirmed','in_kitchen','ready') then
    insert into public.order_timeline_event_recipients(event_id,target_role,requires_action)
      values(v_event,'kitchen',false);
  end if;
  return jsonb_build_object('ok',true,'orderId',p_order_id,'eventId',v_event,'replayed',false,
    'advisorUserId',v_order.attributed_advisor_id,'payload',v_payload);
end $$;
revoke all on function public.master_ops_return_to_advisor_v1(bigint,text,boolean) from public,anon,service_role;
grant execute on function public.master_ops_return_to_advisor_v1(bigint,text,boolean) to authenticated;
comment on function public.master_ops_return_to_advisor_v1(bigint,text,boolean) is
  'Master Ops: authenticated atomic return to advisor; preserves tasting reservation, lines, money and history. Does not replace dashboard actions.';
commit;
