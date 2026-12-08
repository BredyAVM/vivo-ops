-- One-time, audited repair of the still-unapproved seven items in INV-0561/0562.
-- Run after the approval migration with the requesting administrator in auth.uid().
-- Existing IDs identify reviewed records, never newly generated records.
-- Aborts if review progressed or any later physical count superseded these items.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $repair$
declare v_actor uuid:=auth.uid(); v_line record; v_line_ids bigint[]; v_movement_ids bigint[]; v_item_count integer;
begin
  if v_actor is null or not exists(select 1 from public.user_roles where user_id=v_actor and role='admin') then
    raise exception 'La reparación requiere al administrador solicitante.';
  end if;
  perform i.id from public.inventory_items i where exists(
    select 1 from public.inventory_count_lines l where l.inventory_count_id in(561,562)
      and l.inventory_item_id=i.id and l.line_status in('submitted','recount_requested'))
    order by i.id for update;
  perform id from public.inventory_counts where id in(561,562) order by id for update;
  perform id from public.inventory_count_lines where inventory_count_id in(561,562) order by id for update;
  if not exists(select 1 from public.inventory_counts where id=561 and status='recount_requested')
    or not exists(select 1 from public.inventory_counts where id=562 and parent_count_id=561 and status='submitted') then
    raise exception 'La revisión avanzó: volver a auditar antes de reparar.';
  end if;
  select array_agg(l.id),array_agg(m.id),count(distinct l.inventory_item_id)
    into v_line_ids,v_movement_ids,v_item_count
    from public.inventory_count_lines l join public.inventory_movements m on m.id=l.movement_id
    where l.inventory_count_id in(561,562) and l.line_status in('submitted','recount_requested')
      and m.movement_type='stock_count' and m.reason_code='physical_count'
      and l.stock_movement_anchor_id is null;
  if coalesce(cardinality(v_line_ids),0)<>14 or v_item_count<>7
    or exists(select 1 from public.inventory_movements r where r.reversal_of_movement_id=any(v_movement_ids))
    or exists(select 1 from public.inventory_movements c join public.inventory_movements m
      on m.inventory_item_id=c.inventory_item_id and m.id>c.id
      where c.id=any(v_movement_ids) and m.movement_type='stock_count' and not m.id=any(v_movement_ids)) then
    raise exception 'Los movimientos o ítems ya no coinciden con la auditoría. No se modificó ningún saldo.';
  end if;
  for v_line in select l.*,m.quantity_units from public.inventory_count_lines l
    join public.inventory_movements m on m.id=l.movement_id
    where l.id=any(v_line_ids) order by l.inventory_item_id,l.movement_id loop
    perform app_private.inventory_apply_delta_v1(
      md5('vivo.inventory.count.pending.cutover.20261208:'||v_line.movement_id::text)::uuid,
      v_line.inventory_item_id,'reversal',-v_line.quantity_units,'pending_count_approval_cutover',
      format('Se retira el efecto provisional del conteo %s, línea %s; pendiente de aprobación del Máster. Movimiento original conservado.',
        v_line.inventory_count_id,v_line.id),null,null,v_actor,v_line.movement_id);
  end loop;
  update public.inventory_counts h set submission_operation_id=(
    select m.operation_id from public.inventory_count_lines l join public.inventory_movements m on m.id=l.movement_id
    where l.inventory_count_id=h.id and l.id=any(v_line_ids) limit 1)
    where h.id in(561,562);
  update public.inventory_count_lines l set
    expected_quantity_units=l.counted_quantity_units-c.quantity_units-coalesce((
      select sum(earlier.quantity_units) from public.inventory_movements earlier
      where earlier.id=any(v_movement_ids) and earlier.inventory_item_id=c.inventory_item_id and earlier.id<c.id),0),
    stock_movement_anchor_id=c.id,
    movement_id=null,
    note=concat_ws(E'\n',nullif(l.note,''),format(
      'Corrección de referencia sin aprobar: referencia previa %s UND. Se conserva el movimiento original %s y su reverso; saldo pendiente de aprobación.',
      l.expected_quantity_units,c.id))
  from public.inventory_movements c where l.id=any(v_line_ids) and l.movement_id=c.id;
end;
$repair$;
commit;
