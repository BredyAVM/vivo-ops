-- Solo catálogo. No lee clientes, pedidos, ventas, preferencias ni configuración de sesión.
with required(fn,anchor) as (values
 ('public.crm_record_play_member_action_v1(bigint,text,text,timestamptz,text)','for update of member_row;'),
 ('public.crm_record_play_member_action_v3(bigint,text,text,timestamptz,text)','for update;'),
 ('app_private.daily_tasks_api_v1(jsonb)',null),
 ('app_private.crm_preference_check_v1(bigint,bigint,text,text,text)',null),
 ('app_private.crm_campaign_state_v1(bigint,text,text)',null)
), checks as (
 select r.fn, p.oid is not null as present,
  case when r.anchor is not null then p.prosecdef and p.proowner=current_user::regrole
   and p.prolang=(select oid from pg_language where lanname='plpgsql')
   and array_length(string_to_array(pg_get_functiondef(p.oid),r.anchor),1)=2
   and strpos(pg_get_functiondef(p.oid),'crm_b4_permit_v1')=0 end as patchable,
   encode(sha256(convert_to(pg_get_functiondef(p.oid),'utf8')),'hex') as definition_sha256
 from required r left join pg_proc p on p.oid=to_regprocedure(r.fn)
)
select current_setting('server_version_num')::int as pg,
 has_schema_privilege('authenticated','app_private','USAGE') as schema_usage,
 (select coalesce(bool_or(has_function_privilege('authenticated',p.oid,'execute') or has_function_privilege('anon',p.oid,'execute')),false)
  from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('crm_record_play_member_action_v1','crm_record_play_member_action_v2')) as older_public_access,
 to_regclass('app_private.order_first_contact_v1') is not null and to_regclass('app_private.contact_events_v1') is not null
   and to_regclass('app_private.commercial_product_brands') is not null as b2_tables,
 (select jsonb_agg(to_jsonb(c) order by c.fn) from checks c) as functions,
 (select count(*)::int from pg_proc p where p.pronamespace in ('public'::regnamespace,'app_private'::regnamespace)
   and left(p.proname,7)='crm_b4_') as b4_functions,
 (select count(*)::int from pg_class c where c.relnamespace='app_private'::regnamespace and left(c.relname,7)='crm_b4_') as b4_objects,
 (select count(*)::int from pg_event_trigger where evtenabled<>'D') as enabled_ddl_events,
 (select jsonb_agg(t.tgname order by t.tgname) from pg_trigger t where not t.tgisinternal
   and t.tgrelid in (to_regclass('app_private.daily_tasks_v1'),to_regclass('public.crm_play_members'),
     to_regclass('public.crm_play_redemptions'))) as installed_triggers;
