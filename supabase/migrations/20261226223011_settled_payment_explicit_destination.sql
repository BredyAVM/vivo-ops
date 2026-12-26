-- Extend the same locked settlement to an exact, explicitly reviewed change.
-- Preserve the existing receipt identity, pricing/role checks and POS evidence.
begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $patch$
declare
  fn regprocedure := 'app_private.confirm_payment_report_atomic_v1(jsonb)'::regprocedure;
  d text := pg_get_functiondef(fn);
  a int;
  b int;
begin
  if (select md5(replace(prosrc,chr(13),'')) from pg_proc where oid=fn)
      is distinct from '8f395518cb25338dd5a031ce974ce61c' then
    raise exception 'Payment confirmation changed; review the settlement patch';
  end if;
  d:=replace(d,'v_full_credit','v_full_settlement');
  a:=strpos(d,'  -- Compare the preview selected by the operator');
  b:=strpos(d,'    -- A distinct, later POS receipt');
  if a=0 or b<=a then raise exception 'Review block missing'; end if;
  d:=overlay(d placing $review$  -- Bind the click to both its destination and the locked amount. Never
  -- infer an operator decision from a zero balance or a missing change line.
  if p_input ? 'expectedFullFundUsd' or p_input ? 'expectedFullChangeUsd' then
    if v_before.pending_usd is distinct from 0 or v_currency<>'VES'
      or (p_input ? 'expectedFullFundUsd' and v_handling is distinct from 'store_fund')
      or (p_input ? 'expectedFullChangeUsd' and v_handling is distinct from 'change_given')
      or jsonb_typeof(coalesce(p_input->'expectedFullFundUsd',p_input->'expectedFullChangeUsd')) is distinct from 'number'
      or coalesce(p_input->>'expectedFullFundUsd',p_input->>'expectedFullChangeUsd')::numeric is distinct from v_usd
    then raise exception 'El saldo o el destino cambió. Actualiza la orden y revisa el importe para el fondo o el cambio.' using errcode='22023'; end if;
  end if;
  if v_before.pending_usd=0 and v_currency='VES'
    and exists(select 1 from app_private.payment_rate_reviews_v1 e
      where e.report_id=v_report_id and e.coverage_pending_usd>0) then
    if not v_master then raise exception 'Solo Máster o Administración puede confirmar el segundo pago.' using errcode='42501'; end if;
    if v_handling is null or v_handling not in ('store_fund','change_given') then
      raise exception 'La orden ya está pagada. Elige Guardar en fondo o Entregar cambio. No se confirmó nada.' using errcode='22023';
    elsif v_handling='store_fund' and not (p_input ? 'expectedFullFundUsd') then
      raise exception 'La orden ya está pagada. Actualiza y elige Guardar en fondo por el importe completo.' using errcode='22023';
    elsif v_handling='change_given' and (
      not (p_input ? 'expectedFullChangeUsd') or jsonb_array_length(v_changes)=0
      or p_input->'expectedChangeDebtUsd' is distinct from '0'::jsonb
      or exists(select 1 from jsonb_array_elements(v_changes) x where jsonb_typeof(x->'amount') is distinct from 'number')
    ) then
      raise exception 'El cambio debe cubrir el pago completo sin generar deuda. Revisa las cuentas y los importes.' using errcode='22023';
    end if;
$review$ from a for b-a);
  -- The POS, rate, amount, account, price hash and reference checks remain intact.
  d:=replace(d,'    v_full_settlement:=true;', $native$    if v_handling='change_given'
      and exists(select 1 from jsonb_array_elements(v_changes) x where x->>'currency'='VES')
      and not exists(select 1 from jsonb_array_elements(v_changes) x where x->>'currency'='VES'
          and (x->>'rate')::numeric is distinct from v_rate)
      and (select round(sum((x->>'amount')::numeric *
          case when x->>'currency'='USD' then v_rate else 1 end),2)
          from jsonb_array_elements(v_changes) x) is distinct from v_amount
    then raise exception 'El cambio en bolívares a la misma tasa debe coincidir con el pago original.' using errcode='22023'; end if;
    v_full_settlement:=true;$native$);
  d:=replace(d,'    v_fund := greatest(0,v_excess-v_change_total);',$exact$    if v_full_settlement and v_change_total is distinct from v_usd then
      raise exception 'El cambio debe ser exacto. No se permite dejar un resto en fondo ni crear deuda.' using errcode='22023';
    end if;
    v_fund := greatest(0,v_excess-v_change_total);$exact$);
  a:=strpos(d,'    select * into strict v_final from public.get_order_financial_state');
  b:=strpos(d,'    v_payload:=v_payload||jsonb_build_object(''settled_by_movement_id''');
  if a=0 or b<=a then raise exception 'Reconciliation block missing'; end if;
  d:=overlay(d placing $verify$    if (v_handling='store_fund' and (v_fund_id is null or v_fund is distinct from v_usd or v_change_total<>0))
      or (v_handling='change_given' and (v_fund_id is not null or v_fund<>0 or v_change_total is distinct from v_usd))
    then raise exception 'El pago no coincide con el destino elegido. No se confirmó nada.' using errcode='22023'; end if;
$verify$ from a for b-a);
  -- The canonical reader uses the operation receipt for certified change.
  d:=replace(d,'  return v_result;', $finish$  if v_full_settlement then
    select * into strict v_final from public.get_order_financial_state(v_order.id,v_date,v_rate);
    if v_final.pending_usd is distinct from 0 or v_final.overpaid_usd is distinct from 0
      or v_final.confirmed_paid_usd is distinct from v_before.confirmed_paid_usd
      or v_final.total_usd is distinct from v_before.total_usd then
      raise exception 'No se pudo conciliar el segundo pago. No se guardó ningún movimiento.' using errcode='22023';
    end if;
  end if;
  return v_result;$finish$);
  if strpos(d,'v_full_settlement:=true;')=0 or strpos(d,'El cambio debe ser exacto')=0
    or strpos(d,'El cambio en bolívares')=0 or strpos(d,'v_final.total_usd')=0 then
    raise exception 'Settlement safeguards missing';
  end if;
  execute d;
end $patch$;
commit;
