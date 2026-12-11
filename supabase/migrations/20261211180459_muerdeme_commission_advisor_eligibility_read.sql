-- user_roles is intentionally self-readable only. An invoker cannot inspect
-- another advisor's role directly, even when the caller is an administrator.
-- Reuse the existing advisor directory used by the commission eligibility
-- loader; retain the active/receives_commissions checks and invoker privileges.
-- No published snapshot, policy, grant, incentive amount or period is changed.
do $migration$
declare
  definition text := pg_get_functiondef('app_private.muerdeme_incentive_state_v1(bigint)'::regprocedure);
  needle text := 'join public.user_roles u on u.user_id=p.id and u.role::text=''advisor''';
  replacement text := 'join public.get_advisor_profiles() u on u.user_id=p.id ';
begin
  if strpos(definition, replacement) > 0 then return; end if;
  if (length(definition) - length(replace(definition, needle, ''))) / length(needle) <> 1 then
    raise exception 'Unexpected incentive eligibility definition; review before applying';
  end if;
  execute replace(definition, needle, replacement);
end $migration$;
