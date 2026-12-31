-- Entry from a trusted writer in the SAME transaction only. Does not give
-- a redeemable token, open a public RPC or change a price or payment.
begin;
create function app_private.crm_b6_recheck_order_v1(
 p_order bigint,p_member bigint,p_certificate uuid default null,p_bottle_item bigint default null
) returns jsonb language plpgsql volatile security invoker set search_path='' as $lock$
declare cid bigint; kind text; candidate jsonb;
begin
 if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'Se requiere lectura actualizada del pedido.' using errcode='P6310';
 end if;
 select m.client_id into strict cid
 from public.orders o join public.crm_play_members m on m.client_id=o.client_id
 join public.profiles pr on pr.id=auth.uid() and pr.is_active
 where o.id=p_order and m.id=p_member and o.source::text in ('advisor','master')
   and o.attributed_advisor_id=m.advisor_id_snapshot
   and exists(select from public.user_roles r where r.user_id=pr.id and
     (r.role in ('master','admin') or (r.role='advisor' and o.source::text='advisor' and pr.id=m.advisor_id_snapshot)));
 -- Serialize both brands for the same client. Order lines cannot change in
 -- the gap between checking the eligible cents and the caller's final write.
 perform 1 from public.clients where id=cid for update;
 perform 1 from public.orders where id=p_order and client_id=cid for update;
 perform 1 from public.crm_play_members where id=p_member and client_id=cid for update;
 perform 1 from public.order_items where order_id=p_order order by id for update;
 perform 1 from app_private.crm_b6_switch_v1 where enabled for share;
 if not found then raise no_data_found; end if;
 select x.brand into strict kind from public.crm_play_members m
 join app_private.crm_b6_play_v1 x on x.play_id=m.play_id and x.kind='benefit'
 join public.orders o on o.client_id=m.client_id and o.attributed_advisor_id=m.advisor_id_snapshot
 where o.id=p_order and m.id=p_member and m.client_id=cid and o.source::text in ('advisor','master')
   and exists(select from public.profiles pr join public.user_roles r on r.user_id=pr.id
     where pr.id=auth.uid() and pr.is_active and (r.role in ('master','admin')
       or (r.role='advisor' and o.source::text='advisor' and pr.id=m.advisor_id_snapshot)));
 if kind='vivo' and p_certificate is null and p_bottle_item is null then
   candidate:=app_private.crm_b6_allocation_v1(p_order,p_member);
   if candidate->>'state'='quote' and (candidate->>'expiresAt')::timestamptz<=clock_timestamp()
     then raise no_data_found;end if;
 elsif kind='muerdeme' and p_certificate is not null then
   candidate:=app_private.crm_b6_menu_quote_v1(p_member,p_order,p_certificate,p_bottle_item);
 else raise no_data_found;
 end if;
 return candidate||jsonb_build_object('redeemable',false,'writable',false);
exception when no_data_found or too_many_rows then
 raise exception 'Pedido o modalidad no disponible.' using errcode='P6311';
end $lock$;
revoke all on function app_private.crm_b6_recheck_order_v1(bigint,bigint,uuid,bigint)
 from public,anon,authenticated,service_role;
commit;
