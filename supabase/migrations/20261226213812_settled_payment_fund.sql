-- A reported bank payment can be confirmed after POS settled the same order.
-- Keep the ordinary guard, duplicate check, locks, audit and retry identity.
-- No historical update. The new branch runs only within Master confirmation.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $patch$
declare
  fn regprocedure := 'app_private.confirm_payment_report_atomic_v1(jsonb)'::regprocedure;
  d text := pg_get_functiondef(fn);
  anchor text;
begin
  if (select md5(replace(prosrc,chr(13),'')) from pg_proc where oid=fn)
     is distinct from '08079daee3e2a1058daa712556aec43c' then
    raise exception 'Review the installed payment confirmation before applying this migration';
  end if;
  d:=replace(d,'  v_fund_id bigint;', $vars$  v_fund_id bigint;
  v_full_credit boolean := false;
  v_prior_coverage numeric;
  v_pos_id bigint;
  v_final record;$vars$);
  anchor:='  update public.payment_reports set operation_date=v_date where id=v_report_id;';
  d:=replace(d,anchor,$prepare$  -- Compare the preview selected by the operator with the locked order.
  if p_input ? 'expectedFullFundUsd' and (
    v_handling is distinct from 'store_fund' or v_before.pending_usd is distinct from 0 or v_currency<>'VES'
    or jsonb_typeof(p_input->'expectedFullFundUsd') is distinct from 'number'
    or (p_input->>'expectedFullFundUsd')::numeric is distinct from v_usd
  ) then
    raise exception 'El saldo cambió. Revisa el importe para el fondo y actualiza la orden.' using errcode='22023';
  end if;
  if v_before.pending_usd=0 and v_currency='VES' and v_handling='store_fund'
     and exists(select 1 from app_private.payment_rate_reviews_v1 e
       where e.report_id=v_report_id and e.coverage_pending_usd>0) then
    if not v_master then raise exception 'Solo Máster o Administración puede confirmar el segundo pago.' using errcode='42501'; end if;
    if not (p_input ? 'expectedFullFundUsd') then
      raise exception 'La orden ya está pagada. Actualiza y elige Guardar en fondo por el importe completo.' using errcode='22023';
    end if;
    -- A distinct, later POS receipt must explain the entire change. A price
    -- edit, manual FX approval, existing surplus or refund cannot qualify.
    select m.id into v_pos_id from public.money_movements m
      join public.money_accounts a on a.id=m.money_account_id and a.account_kind::text='pos'
      join public.payment_reports p on p.id=m.payment_report_id and p.order_id=m.order_id
        and p.status::text='confirmed' and p.confirmed_movement_id=m.id
      where m.order_id=v_order.id and m.status::text='confirmed' and m.direction::text='inflow'
        and m.movement_type::text='order_payment' and m.payment_report_id<>v_report_id
        and m.money_account_id<>v_account_id and m.confirmed_at>=v_report.created_at
        and m.movement_date=v_date and m.currency_code::text='VES'
        and m.amount=v_amount and m.exchange_rate_ves_per_usd=v_rate and m.amount_usd_equivalent=v_usd
        and public.normalize_payment_reference_key(m.reference_code)<>public.normalize_payment_reference_key(v_report.reference_code)
      order by m.id limit 1 for update of m;
    if v_pos_id is null or v_order.client_id is null or v_report.event_payment_id is not null
      or p_input->>'paymentKind' is not null or v_report.confirmed_movement_id is not null
      or v_report.operation_date is distinct from v_date
      or v_report.reported_money_account_id is distinct from v_account_id
      or nullif(btrim(v_report.reference_code),'') is null
      or btrim(p_input->>'reference') is distinct from btrim(v_report.reference_code)
      or not exists(select 1 from public.money_accounts where id=v_account_id and account_kind::text='bank')
      or not exists(select 1 from app_private.payment_operation_day_rates_v1(v_date) where rate=v_rate)
      or v_before.pending_bs is distinct from 0 or v_before.overpaid_usd is distinct from 0
      or v_before.confirmed_paid_usd is distinct from v_usd or v_before.total_usd is distinct from v_usd
      or exists(select 1 from public.client_fund_movements where order_id=v_order.id)
      or exists(select 1 from public.money_movements where order_id=v_order.id
        and status::text='confirmed' and movement_type::text='order_payment' and id<>v_pos_id)
    then raise exception 'No se pudo validar que sean dos pagos completos. Revisa los cobros y sus referencias.' using errcode='22023'; end if;
    -- Preserve baseline, original quote, rate, approval and pricing evidence.
    -- The existing trigger still checks the report, price hash and consumption.
    update app_private.payment_rate_reviews_v1 e set coverage_pending_usd=0,coverage_pending_bs=0
      where e.report_id=v_report_id and e.order_id=v_order.id and e.source='operation_day_rate'
        and e.decision='reported' and e.approved_at is not null and e.approved_quote_id is null
        and e.consumed_movement_id is null and e.reported_rate=v_rate and e.coverage_rate=v_rate
        and e.reported_amount=v_amount and e.coverage_pending_usd=v_usd and e.coverage_pending_bs=v_amount
      returning e.baseline_pending_usd into v_prior_coverage;
    if not found then raise exception 'La cobertura de la revisión de tasa no admite el abono íntegro al fondo.' using errcode='22023'; end if;
    v_full_credit:=true;
  end if;
$prepare$||anchor);
  anchor:='  if v_excess>0 and v_handling is null then';
  d:=replace(d,anchor,$check$  if v_full_credit and (v_excess is distinct from v_usd or v_after.overpaid_usd is distinct from v_usd) then
    raise exception 'El saldo a favor calculado no coincide con el pago completo.' using errcode='22023';
  end if;
$check$||anchor);
  d:=replace(d,'round(v_fund*coalesce(v_rate,1),2),v_fund,v_account_id',
    'case when v_full_credit then v_amount else round(v_fund*coalesce(v_rate,1),2) end,v_fund,v_account_id');
  anchor:='  insert into public.order_timeline_events(';
  d:=replace(d,anchor,$verify$  if v_full_credit then
    select * into strict v_final from public.get_order_financial_state(v_order.id,v_date,v_rate);
    if v_fund_id is null or v_fund is distinct from v_usd or v_final.pending_usd is distinct from 0
      or v_final.overpaid_usd is distinct from 0 or v_final.confirmed_paid_usd is distinct from v_before.confirmed_paid_usd then
      raise exception 'No se pudo conciliar el abono con la orden pagada.' using errcode='22023';
    end if;
    v_payload:=v_payload||jsonb_build_object('settled_by_movement_id',v_pos_id,'baseline_pending_usd',v_prior_coverage);
  end if;
$verify$||anchor);
  execute d;
end $patch$;
commit;
