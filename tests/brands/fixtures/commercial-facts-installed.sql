create view public.commercial_order_facts as
 WITH live_candidates AS (
         SELECT order_row.id,
            order_row.order_number,
            order_row.client_id,
                CASE
                    WHEN NULLIF(order_row.extra_fields #>> '{delivery,completed_at}'::text[], ''::text) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'::text THEN (order_row.extra_fields #>> '{delivery,completed_at}'::text[])::timestamp with time zone
                    WHEN (order_row.extra_fields #>> '{schedule,date}'::text[]) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'::text THEN ((((order_row.extra_fields #>> '{schedule,date}'::text[])::date)::timestamp without time zone + '12:00:00'::time without time zone::interval) AT TIME ZONE 'America/Caracas'::text)
                    ELSE order_row.created_at
                END AS purchased_at,
            order_row.attributed_advisor_id,
            advisor_profile.full_name AS advisor_name_snapshot,
            order_row.fulfillment::text AS fulfillment,
                CASE
                    WHEN (order_row.extra_fields #>> '{pricing,subtotal_after_discount_usd}'::text[]) ~ '^[0-9]+([.][0-9]+)?$'::text THEN round((order_row.extra_fields #>> '{pricing,subtotal_after_discount_usd}'::text[])::numeric, 2)
                    ELSE round(order_row.total_usd, 2)
                END AS net_total_usd,
            array_remove(ARRAY[
                CASE
                    WHEN (EXISTS ( SELECT 1
                       FROM order_items gift_item
                         LEFT JOIN products gift_product ON gift_product.id = gift_item.product_id
                      WHERE gift_item.order_id = order_row.id AND (gift_product.type::text = 'gambit'::text OR gift_item.reward_grant_id IS NOT NULL AND gift_item.reward_purpose = 'customer_gift'::text AND (EXISTS ( SELECT 1
                               FROM advisor_reward_uses wallet_use
                              WHERE wallet_use.order_item_id = gift_item.id AND wallet_use.status = 'used'::text)) OR lower(gift_item.product_name_snapshot) ~~ '%obsequio%'::text OR lower(gift_item.product_name_snapshot) ~~ '%regalo%'::text OR lower(gift_item.product_name_snapshot) ~~ '%premio%'::text OR lower(gift_item.product_name_snapshot) ~~ '%degustaci%'::text OR lower(gift_item.product_name_snapshot) ~~ '%donativo%'::text OR lower(gift_item.product_name_snapshot) ~ '(^|[^a-z0-9])(obs|obsq)([^a-z0-9]|$)'::text))) THEN 'obsequio'::text
                    ELSE NULL::text
                END,
                CASE
                    WHEN (EXISTS ( SELECT 1
                       FROM order_items dondy_item
                      WHERE dondy_item.order_id = order_row.id AND lower(dondy_item.product_name_snapshot) ~~ '%dondy%'::text)) THEN 'dondys'::text
                    ELSE NULL::text
                END], NULL::text) AS gift_tags
           FROM orders order_row
             LEFT JOIN profiles advisor_profile ON advisor_profile.id = order_row.attributed_advisor_id
          WHERE order_row.status = 'delivered'::order_status AND order_row.client_id IS NOT NULL
        )
 SELECT 'historical:'::text || historical_order.id::text AS fact_key,
    'historical'::text AS fact_origin,
    historical_order.id AS source_record_id,
    historical_order.source_control,
    historical_order.client_id,
    historical_order.purchased_at,
    historical_order.attributed_advisor_id,
    historical_order.advisor_name_snapshot,
    historical_order.fulfillment::text AS fulfillment,
    historical_order.event_kind,
    historical_order.net_total_usd,
    historical_order.gift_tags
   FROM historical_orders historical_order
     JOIN historical_import_batches import_batch ON import_batch.id = historical_order.import_batch_id AND import_batch.status = 'ready'::text
UNION ALL
 SELECT 'live:'::text || live_order.id::text AS fact_key,
    'live'::text AS fact_origin,
    live_order.id AS source_record_id,
    live_order.order_number AS source_control,
    live_order.client_id,
    live_order.purchased_at,
    live_order.attributed_advisor_id,
    live_order.advisor_name_snapshot,
    live_order.fulfillment,
        CASE
            WHEN live_order.net_total_usd > 0::numeric THEN 'purchase'::text
            ELSE 'gift_only'::text
        END AS event_kind,
    live_order.net_total_usd,
    live_order.gift_tags
   FROM live_candidates live_order
  WHERE live_order.net_total_usd > 0::numeric OR live_order.net_total_usd = 0::numeric AND cardinality(live_order.gift_tags) > 0;
