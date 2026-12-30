-- JUG-01/B5 · metadata only. Returns one row. Does not call CRM functions.
with sources(signature,expected) as (values
  ('app_private.crm_revision_candidates_v1(bigint,jsonb)','8bee4cc2d2c4a99fe1c2a7f75417ccfac23842a777293e04ef60c778dd50e891'),
  ('app_private.crm_play_has_overlap_conflict_v1(bigint,bigint)','2b271b2b1af3031658ad5ce0bd9c9e2be666bc6e572588735be6b3522976ba99')
), needed(signature) as (values
  ('app_private.crm_offer_rest_bounds_v1(jsonb,timestamptz)'),
  ('app_private.crm_clients_with_products_v1(jsonb,timestamptz)'),
  ('app_private.crm_purchased_product_ids_v1(jsonb)'),
  ('app_private.crm_had_excluded_offer_v1(bigint,timestamptz,jsonb)'),
  ('app_private.crm_received_gift_last_month_v1(bigint,timestamptz)'),
  ('public.crm_client_metrics_v1(integer,timestamptz)')
)
select current_setting('server_version_num') as server_version,
  has_schema_privilege('service_role','app_private','USAGE') as service_schema,
  (select bool_and(encode(sha256(convert_to(regexp_replace(p.prosrc,'[[:space:]]','','g'),'UTF8')),'hex')
    is not distinct from s.expected) from sources s left join pg_proc p on p.oid=to_regprocedure(s.signature)) as matches_sources,
  (select bool_and(to_regprocedure(signature) is not null) from needed) as has_dependencies,
  (select position('public.commercial_vivo_order_facts' in p.prosrc)>0
    from pg_proc p where p.oid=to_regprocedure('public.crm_client_metrics_v1(integer,timestamptz)')) as vivo_metrics,
  not exists(select from pg_proc where proname='crm_play_group_draft_v1' and pronamespace='public'::regnamespace)
    and to_regclass('app_private.crm_group_switch_v1') is null
    and to_regclass('app_private.crm_group_cuts_v1') is null
    and to_regclass('app_private.crm_group_history_v1') is null as unused_names;
