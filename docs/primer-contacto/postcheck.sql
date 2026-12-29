-- Read only. Before enable/after rollback capture should be false.
select exists(select from app_private.contact_switch_v1 where enabled) as capture,
 (select count(*) from pg_class c where c.relnamespace='app_private'::regnamespace
    and c.relname in ('contact_switch_v1','contact_events_v1','order_first_contact_v1')
    and c.relrowsecurity) as protected_tables,
 (select count(*) from pg_class c cross join unnest(array['anon','authenticated','service_role']) r
    where c.relnamespace='app_private'::regnamespace
    and c.relname in ('contact_switch_v1','contact_events_v1','order_first_contact_v1')
    and has_table_privilege(r,c.oid,'select,insert,update,delete,truncate')) as exposed_tables,
 (select count(*) from pg_proc p where p.pronamespace='public'::regnamespace and not p.prosecdef
    and p.proname in ('advisor_contact_enabled_v1','crm_first_contact_v1','advisor_create_order_contact_v1')
    and has_function_privilege('authenticated',p.oid,'execute')
    and not has_function_privilege('anon',p.oid,'execute')) as restricted_invokers,
 (select count(*) from pg_trigger where tgrelid='public.orders'::regclass and tgenabled='O'
    and tgname in ('capture_automatic_order_contact_v1','capture_advisor_contact_v1')) as order_triggers;
