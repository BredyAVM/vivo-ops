-- JUG-01/B5 · owner metadata and switch status only. No CRM rows or histories.
with tables as (
  select oid,relrowsecurity from pg_class where relnamespace='app_private'::regnamespace
    and relname in ('crm_group_switch_v1','crm_group_cuts_v1','crm_group_history_v1')
), api as (
  select oid,prosecdef,pronamespace from pg_proc where proname='crm_play_group_draft_v1'
    and pronamespace in ('app_private'::regnamespace,'public'::regnamespace)
)
select
  (select count(*)=3 and bool_and(relrowsecurity) from tables) as private_rls,
  not exists(select from tables t cross join (values ('anon'),('authenticated'),('service_role')) r(role_name)
      where has_table_privilege(role_name,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) as no_direct_grants,
  (select count(*)=2 and bool_and(prosecdef=(pronamespace='app_private'::regnamespace)
       and not has_function_privilege('anon',oid,'EXECUTE')
       and not has_function_privilege('authenticated',oid,'EXECUTE')
       and has_function_privilege('service_role',oid,'EXECUTE')) from api) as api_restricted,
  exists(select from app_private.crm_group_switch_v1 where enabled) as enabled;
