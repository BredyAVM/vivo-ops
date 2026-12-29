-- Read-only metadata. No business rows. Check all prerequisites before staging.
with required(tbl,cols) as (values
('public.orders','id client_id created_by_user_id attributed_advisor_id advisor_creation_idempotency_key source order_number status extra_fields'),
('public.order_items','order_id product_id qty'),
('public.profiles','id is_active'),
('public.user_roles','user_id role'),
('public.clients','id is_active full_name primary_advisor_id advisor_assignment_updated_at'),
('public.products','id type inventory_group sku name extra_fields'),
('app_private.commercial_brands','code'),
('app_private.commercial_product_brands','brand_code product_id')
), missing as (
 select tbl||'.'||col as name from required cross join lateral unnest(string_to_array(cols,' ')) col
 where not exists (select 1 from pg_attribute where attrelid=to_regclass(tbl) and attname=col and not attisdropped)
), writer as (
 select p.oid,p.prosecdef,p.proargnames,md5(p.prosrc) body_hash from pg_proc p
 where p.oid=to_regprocedure('public.advisor_create_order_atomic_v1(uuid,bigint,public.fulfillment_type,numeric,numeric,text,text,text,text,jsonb,jsonb,bigint)')
)
select current_setting('server_version') pg_version,
 has_schema_privilege('authenticated','app_private','usage') as private_usage,
 array(select name from missing) missing_columns,
 (select has_function_privilege('authenticated',oid,'execute') and not prosecdef from writer) as writer_invoker,
 (select body_hash from writer) as writer_hash,
 (select proargnames from writer) as writer_arguments,
 array(select t from unnest(array['app_private.order_first_contact_v1','app_private.contact_switch_v1','app_private.contact_events_v1']) t where to_regclass(t) is not null) collisions,
 array(select proname from pg_proc where pronamespace in ('app_private'::regnamespace,'public'::regnamespace)
   and proname in ('advisor_create_order_contact_v1','crm_first_contact_v1','advisor_contact_enabled_v1','first_contact_v1','capture_automatic_order_contact_v1','capture_advisor_contact_v1','validate_contact_brand_v1')) functions_present,
 array(select tgname from pg_trigger where tgrelid='public.orders'::regclass and tgname in ('capture_automatic_order_contact_v1','capture_advisor_contact_v1')) triggers_present;
