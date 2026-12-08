-- Explicit, non-persistent verification of the reported order. Always ROLLBACK.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
select set_config('request.jwt.claim.sub', attributed_advisor_id::text, true),
  set_config('request.jwt.claims', jsonb_build_object('sub', attributed_advisor_id, 'role', 'authenticated')::text, true)
from public.orders where id = 4636;
set local role authenticated;

do $verify$
declare
  o public.orders%rowtype;
  items_before jsonb;
  adjustments_before jsonb;
  lines jsonb;
  patch jsonb;
  changed jsonb;
  field text;
begin
  select * into strict o from public.orders where id = 4636;
  if o.status::text not in ('created','queued') then
    raise exception 'Order changed state; do not reset it for this test.';
  end if;
  select jsonb_agg(to_jsonb(i) order by i.id),
    jsonb_agg(to_jsonb(i) || jsonb_build_object('order_item_id', i.id) order by i.id)
    into items_before, lines from public.order_items i where i.order_id = o.id;
  select jsonb_agg(to_jsonb(a) order by a.id) into adjustments_before
    from public.order_admin_adjustments a where a.order_id = o.id;
  patch := to_jsonb(o) || jsonb_build_object('status', 'created', 'extra_fields',
    jsonb_set(o.extra_fields, '{documents}', coalesce(o.extra_fields->'documents','{}') ||
      '{"has_invoice":true,"invoice_data_note":"VERIFICACION REVERTIDA"}'::jsonb));

  -- Attempts to change a negotiated price/quantity/identity must still fail.
  foreach field in array array['qty','pricing_origin_amount','line_total_usd','product_id'] loop
    changed := jsonb_set(lines, array['0',field], '999'::jsonb);
    begin
      perform public.update_order_core_atomic_v1(o.id, o.last_modified_at, patch, changed);
      raise exception 'An unauthorized commercial change was accepted: %', field;
    exception when insufficient_privilege then
      if SQLERRM not like 'Solo Administración puede cambiar una línea%' then raise; end if;
    end;
  end loop;

  perform public.update_order_core_atomic_v1(o.id, o.last_modified_at, patch, lines);
  if (select jsonb_agg(to_jsonb(i) order by i.id) from public.order_items i where i.order_id=o.id)
    is distinct from items_before then raise exception 'Item identity, composition, prices or approval changed'; end if;
  if (select jsonb_agg(to_jsonb(a) order by a.id) from public.order_admin_adjustments a where a.order_id=o.id)
    is distinct from adjustments_before then raise exception 'Commission evidence changed'; end if;
  if (select extra_fields->'event_budget' from public.orders where id=o.id)
    is distinct from o.extra_fields->'event_budget' then raise exception 'Event commission metadata changed'; end if;
  if not (select coalesce((extra_fields#>>'{documents,has_invoice}')::boolean,false) from public.orders where id=o.id)
    then raise exception 'Invoice data was not saved inside the transaction'; end if;
  if (select total_usd from public.orders where id=o.id) <> o.total_usd
    then raise exception 'A fiscal-data-only change altered the agreed total'; end if;
end;
$verify$;
set constraints all immediate;
select jsonb_build_object('order',4636,'advisor_invoice_save',true,
  'unchanged_prices_and_composition',true,'unchanged_commission_evidence',true,
  'commercial_changes_rejected',4,'committed_changes',false) as verification;
rollback;
