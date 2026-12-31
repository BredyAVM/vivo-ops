-- Install only with the native publisher and benefits.sql. No new order writer.
-- The existing CRM guards remain authoritative for selection, amount, minimum,
-- fulfillment, validity, redemption, release, cancellation and finance.
begin;
set local lock_timeout='2s';
create function app_private.crm_b6_offer_guard_v1() returns trigger
language plpgsql security definer set search_path='' as $offer_guard$
declare binding record;
begin
 if tg_op='UPDATE' and old.play_id is distinct from new.play_id and
    exists(select from app_private.crm_b6_play_v1 where play_id=old.play_id)
 then raise exception 'No se puede trasladar un beneficio de grupo.' using errcode='42501'; end if;
 select b.kind,b.brand into binding from app_private.crm_b6_play_v1 b where b.play_id=new.play_id;
 if not found then return new; end if;
 if binding.kind is distinct from 'benefit' or binding.brand is distinct from 'vivo'
    or exists(select from public.crm_plays p where p.id=new.play_id and p.rules_snapshot->'b6_scoped'='true'::jsonb)
    or not exists(select from public.products p where p.id=new.product_id and p.is_active
       and coalesce(nullif(p.extra_fields->>'commercial_brand',''),'vivo')='vivo'
       and p.extra_fields->>'muerdeme_menu_entry_id' is null
       and coalesce(p.extra_fields->>'catalog_access_scope','') not in ('admin_internal','advisor_gift_only','gambit_disabled'))
 then raise exception 'Esta modalidad no admite ese beneficio.' using errcode='42501'; end if;
 return new;
end $offer_guard$;
revoke all on function app_private.crm_b6_offer_guard_v1() from public,anon,authenticated,service_role;
create trigger crm_b6_offer_guard before insert or update on public.crm_play_benefits
 for each row execute function app_private.crm_b6_offer_guard_v1();

-- Check at reservation only. Prior commitments remain deliverable even after
-- reassignment or an opt-out. Never derive exposure from this reservation.
create function app_private.crm_b6_reservation_guard_v1() returns trigger
language plpgsql security definer set search_path='' as $reservation_guard$
declare binding record;
begin
 select g.play_id,g.kind,g.brand,g.draft,g.group_key,m.client_id,m.advisor_id_snapshot,m.workflow_status
 into binding from public.crm_play_members m join app_private.crm_b6_play_v1 g on g.play_id=m.play_id
 where m.id=new.play_member_id;
 if not found then return new; end if;
 if binding.kind is distinct from 'benefit' or binding.brand is distinct from 'vivo'
   or binding.workflow_status='removed' or new.play_benefit_upgrade_id is not null
   or auth.uid() is null or new.reserved_by_user_id is distinct from auth.uid()
   or not exists(
     select from public.orders o join public.profiles actor on actor.id=auth.uid() and actor.is_active
     join public.user_roles r on r.user_id=actor.id
     join public.crm_play_benefits opt on opt.play_id=binding.play_id and opt.id=new.play_benefit_id
     where o.id=new.order_id and o.source::text in ('advisor','master')
       and o.client_id=binding.client_id and o.attributed_advisor_id=binding.advisor_id_snapshot
       and opt.product_id=new.product_id
       and ((r.role='advisor' and actor.id=binding.advisor_id_snapshot and o.source::text='advisor')
            or r.role in ('master','admin'))
   ) or not exists(
     select from app_private.crm_b6_queue_v1(binding.draft) q
     where q.client=binding.client_id and q.advisor=binding.advisor_id_snapshot
       and q.group_key=binding.group_key and q.brand=binding.brand and q.step='launched'
   ) then raise exception 'No se pudo verificar el beneficio de esta participación.' using errcode='42501'; end if;
 perform app_private.crm_b6_validate_offer_v1(binding.play_id);
 return new;
end $reservation_guard$;
revoke all on function app_private.crm_b6_reservation_guard_v1() from public,anon,authenticated,service_role;
create trigger crm_b6_reservation_guard before insert on public.crm_play_redemptions
 for each row execute function app_private.crm_b6_reservation_guard_v1();
commit;
