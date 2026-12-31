-- After writer-b4.sql. Accounting observation only. Admin receives aggregated
-- commercial values inside the existing statistics response, never a new RPC.
begin;
set local lock_timeout='2s';

create function app_private.crm_b6_economics_v1(r app_private.crm_b6_reservation_v1,p_play bigint)
returns table(at_time timestamptz, contribution integer)
language plpgsql stable security invoker set search_path='' as $economics$
declare
 q jsonb:=r.evidence->'quote';
 split jsonb;
 valid boolean;
begin
 -- Reuse exactly one financial verification per reservation. This also
 -- excludes a traditional redemption, a reversal, or a pending collection.
 at_time:=app_private.crm_b6_delivered_at_v1(r);
 if at_time is null then return;end if;
 if r.brand<>'vivo' then return next;return;end if;
 contribution:=0; -- delivered, but keep out of the split until reconciled
 if r.credit_cents=400 and r.evidence->'playId'=to_jsonb(p_play)
    and q->>'state'='quote' and q->'orderId'=to_jsonb(r.order_id)
    and q->'quotedCents'=to_jsonb(r.credit_cents)
    and q->'projectedTotalCents'=to_jsonb(r.base_cents-r.credit_cents)
    and jsonb_typeof(q->'allocationCents')='array'
    and exists(select from public.crm_play_members m where m.id=r.member_id
       and m.play_id=p_play and m.client_id=r.client_id and m.advisor_id_snapshot=r.advisor_id)
 then
   split:=app_private.crm_b6_cheque_split_v1(r.credit_cents::integer);
   begin
     select count(*)=count(distinct a.item)
       and sum(a.credit)=r.credit_cents
       and sum(a.company)=(split->>'vivoCents')::int
       and sum(a.advisor)=(split->>'advisorCents')::int
       and sum(a."ordinaryNet")>=1500
       and to_jsonb(sum(a."ordinaryNet"))=q->'eligibleCents'
       and bool_and((a."ordinaryNet">=0 and a."projectedNet">=0
         and a.credit=a."ordinaryNet"-a."projectedNet" and a.advisor>=0 and a.company>=0
         and a.advisor+a.company=a.credit and exists(select from public.order_items i
            where i.order_id=r.order_id and i.id=a.item)) is true)
     into valid
     from jsonb_to_recordset(q->'allocationCents') as a(
       item bigint,"ordinaryNet" bigint,"projectedNet" bigint,credit bigint,company bigint,advisor bigint);
     if valid then contribution:=r.credit_cents::integer;end if;
   exception when data_exception then contribution:=0;
   end;
 end if;
 return next;
end $economics$;
revoke all on function app_private.crm_b6_economics_v1(app_private.crm_b6_reservation_v1,bigint)
 from public,anon,authenticated,service_role;

-- Keep all origin counts and the existing role/flag checks. Only authorized
-- VIVO pilot cheques publish the subset. Never add it back to total.
do $install$
declare src text; x record;
begin
 select pg_get_functiondef(oid) into src from pg_proc
 where oid='app_private.crm_b4_statistics_v1(bigint)'::regprocedure and proowner=current_user::regrole
   and prosecdef and provolatile='s';
 if src is null or strpos(src,'u.role::text=''admin''')=0 or strpos(src,'b6Vivo')<>0 then
    raise exception 'Verifica la versión de estadísticas de Administración.';end if;
 for x in select * from (values
   ($a$false)) brand_ok$a$,$b$false)) brand_ok,null::integer contribution$b$),
   ($a$r.reserved_at,observed.at_time,true$a$,$b$r.reserved_at,observed.at_time,true,observed.contribution$b$),
   ($a$(select app_private.crm_b6_delivered_at_v1(r) at_time) observed$a$,
    $b$app_private.crm_b6_economics_v1(r,p_play_id) observed$b$),
   ($a$end category$a$,$b$end category,u.contribution$b$),
   ($a$into result from classified;$a$,$b$|| case when play_brand='vivo' and exists (
       select from app_private.crm_b6_play_v1 x
       join app_private.crm_b6_batch_v1 b on b.draft=x.draft
       join app_private.crm_group_history_v1 h on (h.id,h.version)=(b.draft,b.revision)
       join lateral jsonb_array_elements(h.plan->'groups') g on g->>'id'=x.group_key
       where x.play_id=p_play_id and x.kind='benefit' and x.brand='vivo'
         and g#>>'{cheque,kind}' in ('new_client','reconnect')
         and g->'cheque' @> '{"version":1,"minimumCents":1500,"valueCents":400}'::jsonb
     ) then jsonb_build_object('b6Vivo',jsonb_build_object(
       'uses',count(*) filter(where contribution>0),
       'creditCents',coalesce(sum(contribution),0),
       'vivoCents',coalesce(sum(contribution),0)*3/4,
       'advisorCents',coalesce(sum(contribution),0)/4,
       'review',count(*) filter(where contribution=0)))
     else '{}'::jsonb end
    into result from classified;$b$)
 ) as patches(anchor,replacement) loop
   if cardinality(string_to_array(src,x.anchor))<>2 then
     raise exception 'No se reconoce el contrato de estadísticas de B4.';end if;
   src:=replace(src,x.anchor,x.replacement);
 end loop;
 execute src;
end $install$;
commit;
