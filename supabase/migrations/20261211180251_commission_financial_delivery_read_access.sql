-- get_order_financial_state_block3 is SECURITY INVOKER and reads these five
-- identifiers to recognize delivery change already recorded in money_movements.
-- The July delivery read model deliberately revoked table-wide SELECT. Keep
-- that boundary: restore only the columns needed by the October accounting
-- dependency, under the existing master/admin/counter SELECT policies.
-- No balances, formulas, policies, or existing commission periods are changed.
-- Column visibility is intentional; row access remains restricted by RLS.
begin;

do $migration$
begin
  if exists (
    select 1 from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname in ('delivery_settlements', 'delivery_settlement_entries')
      and not c.relrowsecurity
  ) or (
    select count(*) from pg_policies
    where schemaname = 'public' and cmd = 'SELECT'
      and (tablename, policyname) in (
        ('delivery_settlements', 'Delivery settlements are operationally readable'),
        ('delivery_settlement_entries', 'Delivery settlement entries are operationally readable')
      )
  ) <> 2 then
    raise exception 'Delivery read policies and RLS must be present before restoring financial reads';
  end if;
end $migration$;

grant select (id, order_id)
  on public.delivery_settlements to authenticated;
grant select (settlement_id, money_movement_id, entry_type)
  on public.delivery_settlement_entries to authenticated;

commit;
