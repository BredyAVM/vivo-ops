begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

-- Audited CRM members/redemptions are customer entitlements and reward grants
-- are advisor remuneration. Neither is a company-funded, variable-burger quota.
-- Reuse orders, menu revisions, certificates and lifecycle; add only the usage
-- ledger. No duplicated catalogue, wallets, balance columns or payment records.
create table app_private.muerdeme_tasting_uses (
  order_item_id bigint primary key, -- survives the existing editor's item rebuild
  order_id bigint not null references public.orders(id),
  advisor_id uuid not null references public.profiles(id),
  client_id bigint not null references public.clients(id),
  client_name text not null,
  quote jsonb not null,
  allocation_slot smallint not null check(allocation_slot between 1 and 5),
  status text not null check(status in ('reserved','used','released')),
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  released_at timestamptz
);
create index muerdeme_tasting_owner_idx on app_private.muerdeme_tasting_uses(advisor_id,status);
-- Structural limit, even if a caller uses an older transaction snapshot.
create unique index muerdeme_tasting_five_slots on app_private.muerdeme_tasting_uses(advisor_id,allocation_slot) where status in ('reserved','used');
create index muerdeme_tasting_order_idx on app_private.muerdeme_tasting_uses(order_id);
create index muerdeme_tasting_client_idx on app_private.muerdeme_tasting_uses(client_id);
create index muerdeme_tasting_actor_idx on app_private.muerdeme_tasting_uses(created_by);
alter table app_private.muerdeme_tasting_uses enable row level security;
revoke all on app_private.muerdeme_tasting_uses from public,anon,authenticated,service_role;
grant select on app_private.muerdeme_tasting_uses to authenticated;
create policy tasting_read on app_private.muerdeme_tasting_uses for select to authenticated
  using(exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.is_active)
    and (advisor_id=(select auth.uid()) or (select public.has_role('admin')) or (select public.has_role('master'))));

-- Bounded role-aware reader; the private definer can see global usage under
-- order RLS without giving advisors access to other advisors' customers.
create function app_private.muerdeme_tasting_balances_v1() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  if auth.uid() is null or not exists(select 1 from public.profiles where id=auth.uid() and is_active) then
    raise exception 'Requiere una sesión activa.' using errcode='42501'; end if;
  if not (public.has_role('admin') or public.has_role('master') or public.has_role('advisor')) then return '[]'::jsonb; end if;
  select coalesce(jsonb_agg(value order by value->>'name'),'[]') into result from (
    select jsonb_build_object('advisorId',p.id,'name',coalesce(p.full_name,'Asesor'),'limit',5,
      'reserved',(select count(*) from app_private.muerdeme_tasting_uses u where u.advisor_id=p.id and status='reserved'),
      'used',(select count(*) from app_private.muerdeme_tasting_uses u where u.advisor_id=p.id and status='used'),
      'available',5-(select count(*) from app_private.muerdeme_tasting_uses u where u.advisor_id=p.id and status in('reserved','used')),
      'history',(select coalesce(jsonb_agg(v),'[]') from (select jsonb_build_object('orderNumber',o.order_number::text,
        'client',u.client_name,'status',u.status,'product',u.quote->>'title') v
        from app_private.muerdeme_tasting_uses u join public.orders o on o.id=u.order_id
        where u.advisor_id=p.id order by u.created_at desc,u.order_item_id desc limit 10) h)) value
    from public.profiles p where p.is_active
      and exists(select 1 from public.user_roles r where r.user_id=p.id and r.role::text='advisor')
      and (p.id=auth.uid() or public.has_role('admin') or public.has_role('master'))
    order by p.full_name,p.id limit 1000
  ) rows;
  return result;
end $$;
revoke all on function app_private.muerdeme_tasting_balances_v1() from public,anon;
grant execute on function app_private.muerdeme_tasting_balances_v1() to authenticated;
create function public.muerdeme_tasting_balances_v1() returns jsonb language sql stable security invoker set search_path=''
as $$select app_private.muerdeme_tasting_balances_v1()$$;
revoke all on function public.muerdeme_tasting_balances_v1() from public,anon;
grant execute on function public.muerdeme_tasting_balances_v1() to authenticated;

alter function public.muerdeme_order_quote_v1(jsonb,jsonb) rename to muerdeme_order_quote_without_tasting_v1;
create function public.muerdeme_order_quote_v1(p_selection jsonb,p_expected_revisions jsonb) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare q jsonb; graph jsonb; root jsonb; v jsonb; owner uuid; amount numeric;
begin
  if not p_selection ? 'tastingAdvisorId' then
    return public.muerdeme_order_quote_without_tasting_v1(p_selection,p_expected_revisions); end if;
  owner:=(p_selection->>'tastingAdvisorId')::uuid;
  if owner is null or not public.is_current_active_advisor_v1(owner)
    or not (owner=auth.uid() and public.has_role('advisor') or public.has_role('admin') or public.has_role('master')) then
    raise exception 'No puedes utilizar los cupos de ese asesor.' using errcode='42501'; end if;
  q:=public.muerdeme_order_quote_without_tasting_v1(p_selection-'tastingAdvisorId',p_expected_revisions);
  graph:=public.muerdeme_order_menu_graph_v1((p_selection->>'entryId')::uuid);
  root:=app_private.muerdeme_order_resolve_v1(graph,p_selection);v:=root->'variant';
  if root->'entry'->'document'->>'kind' is distinct from 'burger'
    or (v->'burger'->>'pattyCount')::integer not in (1,2)
    or v->'burger'->'includedFries'->>'entryId' is null
    or p_selection->'friesUpgrade' is distinct from 'null'::jsonb then
    raise exception 'La degustación incluye una hamburguesa simple o doble con sus papas, sin ampliaciones.' using errcode='22023'; end if;
  amount:=(q->>'unitUsd')::numeric-(v->>'priceUsd')::numeric;
  return q||jsonb_build_object('selection',p_selection,'unitUsd',amount,
    'title','Degustación · '||(q->>'title'),
    'detailLines',jsonb_build_array('Obsequio de campaña: hamburguesa y papas. Extras se cobran aparte.')||(q->'detailLines'));
end $$;
revoke all on function public.muerdeme_order_quote_v1(jsonb,jsonb) from public,anon;
grant execute on function public.muerdeme_order_quote_v1(jsonb,jsonb) to authenticated;

-- The ordinary-price INSERT branch overwrote the native configured amount with
-- the inactive adapter's zero price outside Counter. The later menu guard is the
-- authority for BOTH paid and tasting configurations, including forged markers.
do $pricing$
declare body text; anchor text:=E'if tg_op=''INSERT'' and not v_is_crm_item and not v_is_counter_direct_sale\n    and new.admin_price_override_usd is null and new.override_unit_price_usd is null then';
begin
  body:=pg_get_functiondef('public.trg_order_items_set_pricing()'::regprocedure);
  if strpos(body,anchor)=0 then raise exception 'Pricing implementation changed; audit before installing'; end if;
  if not exists(select 1 from pg_trigger where tgrelid='public.order_items'::regclass and tgname='zzz_muerdeme_order_item_guard' and tgenabled='O') then
    raise exception 'Canonical menu pricing guard must be active'; end if;
  body:=replace(body,anchor,replace(anchor,' then',E'\n    and position(''@muerdeme|'' in coalesce(new.notes,''''))=0 then'));
  execute body;
end $pricing$;

-- Trigger-only writer: callers cannot forge a ledger row or a balance. One
-- transaction-level advisor lock serializes reservations across different orders.
create function app_private.muerdeme_tasting_item_v1() returns trigger
language plpgsql security definer set search_path='' as $$
declare existing app_private.muerdeme_tasting_uses; q jsonb; owner uuid; o public.orders; item_id bigint; free_slot smallint;
begin
  item_id:=case when tg_op='DELETE' then old.id else new.id end;
  select * into existing from app_private.muerdeme_tasting_uses where order_item_id=item_id;
  if tg_op<>'DELETE' and position('@muerdeme|' in coalesce(new.notes,''))>0 then
    select substring(line from 11)::jsonb into q from regexp_split_to_table(new.notes,E'\n')line where line like '@muerdeme|%';
    owner:=(q->'selection'->>'tastingAdvisorId')::uuid;
  end if;
  if owner is null and existing.order_item_id is null then return null; end if;
  if auth.uid() is null or not exists(select 1 from public.profiles where id=auth.uid() and is_active) then
    raise exception 'Requiere una sesión activa.' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('muerdeme-tasting-202612:'||coalesce(existing.advisor_id,owner)::text,0));
  if existing.order_item_id is not null then
    if tg_op<>'DELETE' and new.order_id<>existing.order_id then raise exception 'No se puede trasladar un obsequio a otra orden.' using errcode='22023'; end if;
    if existing.status='used' then
      if tg_op='DELETE' or owner is distinct from existing.advisor_id or q is distinct from existing.quote then
        raise exception 'La degustación ya fue entregada; no se puede borrar ni reutilizar su cupo.' using errcode='22023'; end if;
      return null;
    end if;
    if owner is null then
      update app_private.muerdeme_tasting_uses set status='released',released_at=now() where order_item_id=item_id and status='reserved';
      return null;
    end if;
    if owner<>existing.advisor_id then raise exception 'Retira el obsequio antes de cambiar de asesor.' using errcode='22023'; end if;
    if existing.status='reserved' and q=existing.quote and new.order_id=existing.order_id and new.qty=1 then return null; end if;
  end if;
  select * into strict o from public.orders where id=new.order_id;
  if existing.order_item_id is not null and existing.client_id<>o.client_id then raise exception 'El destinatario del obsequio cambió; agrega una nueva partida.' using errcode='22023'; end if;
  if o.source::text<>'advisor' or coalesce(o.attributed_advisor_id,o.created_by_user_id) is distinct from owner
    or o.client_id is null then raise exception 'La degustación debe estar en un pedido del asesor seleccionado y de su cliente.' using errcode='22023'; end if;
  if not public.is_current_active_advisor_v1(owner)
    or not (owner=auth.uid() and public.has_role('advisor') or public.has_role('admin') or public.has_role('master')) then
    raise exception 'No puedes utilizar los cupos de ese asesor.' using errcode='42501'; end if;
  if o.status::text in ('delivered','cancelled') then raise exception 'No se puede agregar una degustación a un pedido terminado.' using errcode='22023'; end if;
  if new.qty<>1 or new.line_total_usd is distinct from (q->>'unitUsd')::numeric then raise exception 'Revisa el obsequio y sus extras.'; end if;
  if (select count(*) from app_private.muerdeme_tasting_uses where advisor_id=owner and status in('reserved','used') and order_item_id<>item_id)>=5 then
    raise exception 'Este asesor ya tiene sus cinco degustaciones entregadas o reservadas. Retira el obsequio o libera un pedido cancelado.' using errcode='22023'; end if;
  select min(n)::smallint into free_slot from generate_series(1,5)n where not exists(select 1 from app_private.muerdeme_tasting_uses
    where advisor_id=owner and allocation_slot=n and status in('reserved','used') and order_item_id<>item_id);
  if free_slot is null then raise exception 'Este asesor ya tiene sus cinco degustaciones entregadas o reservadas.' using errcode='22023'; end if;
  insert into app_private.muerdeme_tasting_uses(order_item_id,order_id,advisor_id,client_id,client_name,quote,allocation_slot,status,created_by)
    select item_id,o.id,owner,o.client_id,coalesce(c.full_name,'Cliente'),q,free_slot,'reserved',auth.uid() from public.clients c where c.id=o.client_id
  on conflict(order_item_id) do update set quote=excluded.quote,allocation_slot=excluded.allocation_slot,status='reserved',released_at=null;
  return null;
exception when unique_violation then
  raise exception 'Los cupos de degustación cambiaron mientras guardabas. Actualiza los cupos e inténtalo de nuevo.' using errcode='40001';
end $$;
revoke all on function app_private.muerdeme_tasting_item_v1() from public,anon,authenticated,service_role;
create trigger zzzzz_muerdeme_tasting_item after insert or update or delete on public.order_items
  for each row execute function app_private.muerdeme_tasting_item_v1();

create function app_private.muerdeme_tasting_order_v1() returns trigger
language plpgsql security definer set search_path='' as $$
declare owner uuid; use_row record; free_slot smallint;
begin
  -- Totals, payments and operational metadata do not alter campaign allowances.
  if new.status is not distinct from old.status and new.client_id is not distinct from old.client_id
    and new.source is not distinct from old.source
    and coalesce(new.attributed_advisor_id,new.created_by_user_id) is not distinct from coalesce(old.attributed_advisor_id,old.created_by_user_id) then return new; end if;
  if not exists(select 1 from app_private.muerdeme_tasting_uses where order_id=new.id) then return new; end if;
  if auth.uid() is null or not exists(select 1 from public.profiles where id=auth.uid() and is_active) then
    raise exception 'Requiere una sesión activa.' using errcode='42501'; end if;
  if (new.client_id is distinct from old.client_id or new.source is distinct from old.source
    or coalesce(new.attributed_advisor_id,new.created_by_user_id) is distinct from coalesce(old.attributed_advisor_id,old.created_by_user_id))
    and exists(select 1 from app_private.muerdeme_tasting_uses u where u.order_id=new.id and (u.status='used'
      or exists(select 1 from public.order_items i where i.id=u.order_item_id))) then
    raise exception 'Retira primero las degustaciones reservadas para cambiar el cliente o asesor; las entregadas conservan su destinatario.' using errcode='22023'; end if;
  if new.status is not distinct from old.status then return new; end if;
  for owner in select distinct advisor_id from app_private.muerdeme_tasting_uses where order_id=new.id and status='reserved' order by advisor_id loop
    perform pg_advisory_xact_lock(hashtextextended('muerdeme-tasting-202612:'||owner::text,0));
  end loop;
  if old.status::text='cancelled' and new.status::text<>'cancelled' and exists(select 1 from public.order_items i join app_private.muerdeme_tasting_uses u on u.order_item_id=i.id
    where i.order_id=new.id and u.status='released') then
    -- Reopening must re-reserve before becoming actionable, not grant free units.
    for owner in select distinct advisor_id from app_private.muerdeme_tasting_uses where order_id=new.id and status='released' order by advisor_id loop
      perform pg_advisory_xact_lock(hashtextextended('muerdeme-tasting-202612:'||owner::text,0));
      if (select count(*) from app_private.muerdeme_tasting_uses where advisor_id=owner and status in('reserved','used'))+
        (select count(*) from app_private.muerdeme_tasting_uses u join public.order_items i on i.id=u.order_item_id
          where u.order_id=new.id and u.advisor_id=owner and u.status='released')>5 then
        raise exception 'No hay cupos de degustación para reabrir este pedido.' using errcode='22023'; end if;
    end loop;
    for use_row in select u.order_item_id,u.advisor_id from app_private.muerdeme_tasting_uses u
      where u.order_id=new.id and u.status='released' and exists(select 1 from public.order_items i where i.id=u.order_item_id) order by u.order_item_id loop
      select min(n)::smallint into free_slot from generate_series(1,5)n where not exists(select 1 from app_private.muerdeme_tasting_uses
        where advisor_id=use_row.advisor_id and allocation_slot=n and status in('reserved','used'));
      if free_slot is null then raise exception 'No hay cupos de degustación para reabrir este pedido.' using errcode='22023'; end if;
      update app_private.muerdeme_tasting_uses set status='reserved',released_at=null,allocation_slot=free_slot where order_item_id=use_row.order_item_id;
    end loop;
  end if;
  if new.status::text='delivered' then
    update app_private.muerdeme_tasting_uses set status='used',delivered_at=now() where order_id=new.id and status='reserved';
  elsif new.status::text='cancelled' then
    update app_private.muerdeme_tasting_uses set status='released',released_at=now() where order_id=new.id and status='reserved';
  end if;
  return new;
exception when unique_violation then
  raise exception 'Los cupos de degustación cambiaron. Actualiza antes de reabrir el pedido.' using errcode='40001';
end $$;
revoke all on function app_private.muerdeme_tasting_order_v1() from public,anon,authenticated,service_role;
create trigger muerdeme_tasting_order before update on public.orders for each row execute function app_private.muerdeme_tasting_order_v1();

-- Gifts (even with paid extras or a VIVO drink) are not a paid burger purchase.
-- A separately purchased burger in the same order remains eligible as usual.
create or replace function app_private.muerdeme_order_has_burger_v1(p_order bigint) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select 1 from app_private.muerdeme_inventory_certificates c join public.order_items i on i.id=c.order_item_id
    where i.order_id=p_order and c.order_id=p_order and c.snapshot->>'status'='ready'
      and not (c.quote->'selection' ? 'tastingAdvisorId')
      and exists(select 1 from jsonb_array_elements(c.snapshot->'kitchen')u where u->>'kind'='burger' and (u->>'quantity')::numeric>0));
$$;
commit;
