-- An invoice request is additive. No editing of lines, payments or fulfillment.
-- A null request previews the same calculation used by the write.
create function app_private.delivered_order_invoice_v1(p_order_id bigint, p_request jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  o public.orders%rowtype;
  docs jsonb;
  pricing jsonb;
  state record;
  tax_usd numeric;
  tax_bs numeric;
  preview jsonb;
  token text;
  companies jsonb;
  company text;
  rif text;
  address text;
  phone text;
  saved_at timestamptz;
  pending numeric;
begin
  if actor is null or not public.is_master_or_admin()
     or not exists(select 1 from public.profiles where id=actor and is_active) then
    raise exception 'Solo Máster o Administración pueden solicitar la factura.' using errcode='42501';
  end if;
  if p_request is not null then
    perform pg_advisory_xact_lock(hashtextextended('order-edit:'||p_order_id::text,0));
    select * into o from public.orders where id=p_order_id for update;
  else
    select * into o from public.orders where id=p_order_id;
  end if;
  if o.status::text is distinct from 'delivered' then
    raise exception 'Selecciona una orden entregada.';
  end if;
  docs := coalesce(nullif(o.extra_fields->'documents','null'::jsonb),'{}'::jsonb);
  pricing := o.extra_fields->'pricing';
  if coalesce((docs->>'has_invoice')::boolean,false)
     or coalesce((pricing->>'invoice_tax_pct')::numeric,0)<>0
     or coalesce((pricing->>'invoice_tax_amount_usd')::numeric,0)<>0
     or coalesce((pricing->>'invoice_tax_amount_bs')::numeric,0)<>0 then
    raise exception 'Esta orden ya tiene factura o IVA. Actualiza el pedido.';
  end if;
  if jsonb_typeof(docs)<>'object' or jsonb_typeof(pricing) is distinct from 'object'
     or coalesce(o.total_usd,0)<=0 or coalesce(o.total_bs_snapshot,0)<=0
     or coalesce((pricing->>'subtotal_after_discount_usd')::numeric,o.total_usd)<>o.total_usd
     or coalesce((pricing->>'subtotal_after_discount_bs')::numeric,o.total_bs_snapshot)<>o.total_bs_snapshot then
    raise exception 'Revisa la base de la orden con Administración antes de agregar IVA.';
  end if;
  select * into strict state from public.get_orders_financial_state(array[o.id],null,null);
  if coalesce(state.pending_usd,0)<=0 then
    raise exception 'Esta orden ya no tiene saldo pendiente. Actualiza el pedido.';
  end if;
  -- Preserve both agreed bases, including discounts and the original FX snapshot.
  tax_usd := round(o.total_usd*0.16,2);
  tax_bs := round(o.total_bs_snapshot*0.16,2);
  preview := jsonb_build_object('orderId',o.id,'clientId',o.client_id,'baseUsd',o.total_usd,
    'taxUsd',tax_usd,'taxPct',16,'totalUsd',o.total_usd+tax_usd,
    'totalBs',o.total_bs_snapshot+tax_bs,'pendingUsd',state.pending_usd+tax_usd,
    'reportsUsd',coalesce(state.pending_reports_usd,0),'confirmedUsd',state.confirmed_paid_usd);
  token := md5(jsonb_build_array(preview,o.last_modified_at,docs,pricing)::text);
  if p_request is null then
    -- Include prior invoices only for this client. Prefer the current profile per tax ID.
    with candidates as (
      select 1 as priority, 0::bigint as seq, data->>'invoiceCompanyName' as company_name,
        data->>'invoiceTaxId' as tax_id, data->>'invoiceAddress' as fiscal_address,
        data->>'invoicePhone' as tel from public.client_company_profiles where client_id=o.client_id
      union all
      select 2,0,billing_company_name,billing_tax_id,billing_address,billing_phone
        from public.clients where id=o.client_id
      union all
      select 3,h.id,h.extra_fields#>>'{documents,invoice_snapshot,company_name}',
        h.extra_fields#>>'{documents,invoice_snapshot,tax_id}',h.extra_fields#>>'{documents,invoice_snapshot,address}',
        h.extra_fields#>>'{documents,invoice_snapshot,phone}' from public.orders h
        where h.client_id=o.client_id and h.status::text<>'cancelled' and h.extra_fields#>>'{documents,has_invoice}'='true'
    ), choices as (
      select distinct on (regexp_replace(upper(tax_id),'[^A-Z0-9]','','g')) *
      from candidates where nullif(btrim(company_name),'') is not null and nullif(btrim(tax_id),'') is not null
      order by regexp_replace(upper(tax_id),'[^A-Z0-9]','','g'),priority,seq desc,company_name
    )
    select coalesce(jsonb_agg(jsonb_build_object('company',company_name,'rif',tax_id,
      'address',coalesce(fiscal_address,''),'phone',coalesce(tel,'')) order by priority,company_name),'[]'::jsonb)
      into companies from choices;
    return preview||jsonb_build_object('version',token,'companies',companies);
  end if;
  if p_request->>'version' is distinct from token then
    raise exception 'La orden o sus pagos cambiaron. Vuelve a abrir la factura.' using errcode='40001';
  end if;
  company:=btrim(p_request->>'company');
  rif:=btrim(p_request->>'rif');
  address:=btrim(p_request->>'address');
  phone:=btrim(p_request->>'phone');
  if jsonb_typeof(p_request)<>'object' or p_request-array['version','company','rif','address','phone']<>'{}'::jsonb
    or exists(select 1 from jsonb_each(p_request) kv where jsonb_typeof(kv.value)<>'string')
    or coalesce(length(company),0) not between 1 and 200 or coalesce(length(rif),0) not between 1 and 32
    or coalesce(length(address),0) not between 1 and 500 or coalesce(length(phone),0) not between 1 and 40
    or company !~ '[^[:space:]]' or address !~ '[^[:space:]]' or rif !~ '[0-9]' or phone !~ '[0-9]' then
    raise exception 'Completa razón social, RIF o cédula, dirección fiscal y teléfono.' using errcode='22023';
  end if;
  docs := docs||jsonb_build_object('has_invoice',true,'invoice_data_note',concat_ws(' | ',company,rif,address,phone),
    'invoice_snapshot',jsonb_build_object('company_name',company,'tax_id',rif,'address',address,'phone',phone));
  pricing := pricing||jsonb_build_object('invoice_tax_pct',16,'invoice_tax_amount_usd',tax_usd,
    'invoice_tax_amount_bs',tax_bs,'total_usd',o.total_usd+tax_usd,'total_bs',o.total_bs_snapshot+tax_bs);
  saved_at:=clock_timestamp();
  update public.orders set total_usd=o.total_usd+tax_usd,total_bs_snapshot=o.total_bs_snapshot+tax_bs,
    extra_fields=o.extra_fields||jsonb_build_object('documents',docs,'pricing',pricing),
    last_modified_by=actor,last_modified_at=saved_at where id=o.id;
  select f.pending_usd into strict pending from public.get_orders_financial_state(array[o.id],null,null) f;
  if pending is distinct from state.pending_usd+tax_usd then
    raise exception 'No se pudo verificar el nuevo saldo. No se guardó la solicitud.';
  end if;
  insert into public.order_admin_adjustments(order_id,adjustment_type,reason,payload,created_by_user_id)
    values(o.id,'other','Factura solicitada después de la entrega',
      preview||jsonb_build_object('kind','delivered_invoice','original_line_total_usd',o.total_usd,
        'override_line_total_usd',o.total_usd+tax_usd,'delta_usd',tax_usd,'invoice_tax_amount_bs',tax_bs),actor);
  insert into public.order_timeline_events(order_id,order_number,event_type,event_group,title,message,severity,actor_user_id,payload)
    values(o.id,o.order_number,'order_modified','modification','Factura solicitada',
      format('%s · IVA 16 %% USD %s · Total USD %s',company,tax_usd,o.total_usd+tax_usd),'info',actor,
      jsonb_build_object('source','delivered_invoice','changed_sections',jsonb_build_array('factura','precio'),
        'change_summary',jsonb_build_array('Factura solicitada después de la entrega',format('IVA 16 %% · USD %s',tax_usd))));
  return preview||jsonb_build_object('saved',true);
end;
$$;

create function public.delivered_order_invoice_v1(p_order_id bigint,p_request jsonb)
returns jsonb language sql security invoker set search_path = ''
as $$ select app_private.delivered_order_invoice_v1(p_order_id,p_request) $$;
revoke all on function app_private.delivered_order_invoice_v1(bigint,jsonb) from public,anon;
revoke all on function public.delivered_order_invoice_v1(bigint,jsonb) from public,anon;
grant execute on function app_private.delivered_order_invoice_v1(bigint,jsonb) to authenticated;
grant execute on function public.delivered_order_invoice_v1(bigint,jsonb) to authenticated;
