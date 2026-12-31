-- Local candidate. Called inside native publication, before any member is added.
-- No API, no application grants, no changes to legacy prices or redemptions.
begin;
create function app_private.crm_b6_validate_offer_v1(p_play_id bigint) returns void
language plpgsql security invoker set search_path='' as $offer$
declare
 meta record;
 option_count integer;
 coupon jsonb;
 cap numeric;
 advisor numeric;
begin
 select m.brand,m.kind,g as arm,p.rules_snapshot as rules,c.source#>>'{definition,brand}' as source_brand
 into strict meta
 from app_private.crm_b6_play_v1 m
 join public.crm_plays p on p.id=m.play_id
 join app_private.crm_b6_batch_v1 b on b.draft=m.draft
 join app_private.crm_group_history_v1 h on (h.id,h.version)=(b.draft,b.revision)
 join app_private.crm_group_cuts_v1 c on c.cut_id=h.cut_id
 join lateral jsonb_array_elements(h.plan->'groups') g on g->>'id'=m.group_key
 where m.play_id=p_play_id;
 if meta.brand is null or meta.brand not in ('vivo','muerdeme') or meta.brand is distinct from meta.source_brand
    or meta.kind is null or meta.kind not in ('contact','benefit') or meta.kind is distinct from meta.arm->>'kind'
    or meta.rules->'b6' is distinct from 'true'::jsonb
    or meta.rules->>'b6_brand' is distinct from meta.brand
    or meta.rules->'b6_contact_only' is distinct from to_jsonb(meta.kind='contact') then
   raise exception 'La modalidad no coincide con el reparto cerrado.' using errcode='P6101';
 end if;
 select count(*) into option_count from public.crm_play_benefits where play_id=p_play_id;
 coupon:=nullif(meta.arm->'coupon','null'::jsonb);
 if meta.rules->'b6_scoped'='true'::jsonb then
   if option_count<>0 or coupon is not null or meta.kind<>'benefit' or meta.arm->'benefits' is distinct from '[]'::jsonb
     or not coalesce((meta.brand='vivo' and meta.rules->>'play_type' in ('new_client','reconnect')
       and meta.arm->'cheque'=jsonb_build_object('version',1,'kind',meta.rules->>'play_type','valueCents',400,'minimumCents',1500)
       and not (meta.arm ? 'menuOffer'))
       or (meta.brand='muerdeme' and meta.arm#>>'{menuOffer,arm}' in ('A','B')
         and jsonb_array_length(meta.arm#>'{menuOffer,burgers}')=4 and not (meta.arm ? 'cheque')),false)
   then raise exception 'La oferta no coincide con el diseño.' using errcode='P6101';end if;
   return;
 end if;
 if meta.kind='contact' then
   if option_count<>0 or meta.arm->'benefits' is distinct from '[]'::jsonb
       or coupon is not null or nullif(meta.rules->'coupon_draft','null'::jsonb) is not null then
     raise exception 'El saludo no admite productos ni cupones.' using errcode='P6102';
   end if;
   return;
 end if;
 -- A menu product id does not identify a variant, recipe or authorized price.
 -- Never grant just a bottle or a free burger in lieu of MD05.
 if meta.brand='muerdeme' then
   raise exception 'Falta vincular la oferta a la configuración de menú de Muérdeme.' using errcode='P6103';
 end if;
 if option_count=0 then raise exception 'Falta el beneficio del grupo.' using errcode='P6104'; end if;
 perform from public.products p join public.crm_play_benefits b on b.product_id=p.id
   where b.play_id=p_play_id order by p.id for share of p,b;
 if exists (
    select from public.crm_play_benefits b left join public.products p on p.id=b.product_id
    where b.play_id=p_play_id and (p.is_active is not true or p.type is null or
      p.type::text not in ('product','combo','promo','gambit','service')
      or coalesce(nullif(p.extra_fields->>'commercial_brand',''),'vivo')<>'vivo'
      or p.extra_fields->>'muerdeme_menu_entry_id' is not null
      or p.extra_fields->>'catalog_access_scope' in ('admin_internal','advisor_gift_only','gambit_disabled')
      or b.unit_advisor_cost_usd<0 or b.unit_company_cost_usd<0
      or b.unit_benefit_value_usd is distinct from b.unit_advisor_cost_usd+b.unit_company_cost_usd
      or b.unit_budget_cost_usd is distinct from b.unit_company_cost_usd)
 ) then raise exception 'Revisa el catálogo VIVO y los aportes de la oferta.' using errcode='P6104'; end if;
 if coupon is null then
   if nullif(meta.rules->'coupon_draft','null'::jsonb) is not null or option_count not between 1 and 8
      or option_count is distinct from jsonb_array_length(meta.arm->'benefits')
      or exists(
        select from jsonb_array_elements(meta.arm->'benefits') x
        where x->'upgradeProductIds' is distinct from '[]'::jsonb or not exists(
          select from public.crm_play_benefits b where b.play_id=p_play_id
            and b.product_id=(x->>'productId')::bigint and b.quantity=(x->>'quantity')::numeric
            and b.unit_benefit_value_usd=round((x->>'unitBenefitValueUsd')::numeric,2)
            and b.unit_company_cost_usd=round((x->>'unitCompanyCostUsd')::numeric,2)
            and b.unit_advisor_cost_usd=round((x->>'unitAdvisorCostUsd')::numeric,2)
        )
      ) then raise exception 'La oferta difiere del grupo guardado.' using errcode='P6105'; end if;
   return;
 end if;
 -- The existing shared family coupon is NOT a general fixed cheque.
 cap:=round((coupon->>'capUsd')::numeric,2);
 advisor:=round((coupon->>'advisorContributionUsd')::numeric,2);
 if cap is null or cap<=0 or advisor is null or advisor not between 0 and cap
    or coupon->'costsReviewed' is distinct from 'true'::jsonb
    or meta.arm->'benefits' is distinct from '[]'::jsonb
    or meta.rules#>>'{coupon_draft,eligibility_mode}' is distinct from 'families'
    or meta.rules#>>'{coupon_draft,execution_support}' is distinct from 'shared_cap_v1'
    or meta.rules#>>'{coupon_draft,economics,review_status}' is distinct from 'approved'
    or meta.rules#>'{coupon_draft,eligible_categories}' is distinct from coupon->'families'
    or meta.rules#>'{coupon_draft,auto_include_new_products}' is distinct from coalesce(coupon->'autoIncludeNewProducts','false'::jsonb)
    or (meta.rules#>>'{coupon_draft,maximum_discount_usd}')::numeric is distinct from cap
    or (meta.rules#>>'{coupon_draft,economics,advisor_contribution_usd}')::numeric is distinct from advisor
    or (meta.rules#>>'{coupon_draft,economics,company_contribution_usd}')::numeric is distinct from cap-advisor
    or exists(select from public.crm_play_benefits b where b.play_id=p_play_id
       and (app_private.crm_coupon_product_for_play_v1(b.product_id,p_play_id) is not true
         or (b.quantity,b.unit_benefit_value_usd,b.unit_advisor_cost_usd) is distinct from (1,cap,advisor)))
 then raise exception 'El cupón no coincide con el límite, familias o aportes del grupo.' using errcode='P6106'; end if;
end $offer$;
revoke all on function app_private.crm_b6_validate_offer_v1(bigint) from public,anon,authenticated,service_role;
commit;
