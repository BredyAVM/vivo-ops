begin;
set local lock_timeout='5s';
set local statement_timeout='30s';

-- Narrow contact correction; existing RLS, identity and commercial guards stay on.
create function public.master_update_client_contact_v1(p_client_id bigint,p_full_name text,
  p_phone text,p_notes text,p_expected_updated_at timestamptz) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  v_old public.clients%rowtype;
  v_new public.clients%rowtype;
  v_name text := btrim(p_full_name);
  v_phone text := nullif(btrim(p_phone),'');
  v_notes text := nullif(btrim(p_notes),'');
  v_extra jsonb;
  v_history jsonb;
begin
  if auth.uid() is null or public.is_master_or_admin() is not true or not exists(
    select 1 from public.profiles where id=auth.uid() and is_active) then
    raise exception 'No autorizado.' using errcode='42501';
  end if;
  if p_client_id is null or p_client_id<=0 then raise exception 'El cliente no es válido.' using errcode='22023'; end if;
  if coalesce(length(v_name),0) not between 1 and 160 then
    raise exception 'El nombre del cliente debe tener entre 1 y 160 caracteres.' using errcode='22023'; end if;
  if v_phone is not null and v_phone !~ '^\+[1-9][0-9]{6,14}$' then
    raise exception 'El teléfono no es válido. Usa un número internacional completo.' using errcode='22023'; end if;
  if coalesce(length(v_notes),0)>2000 then
    raise exception 'Las notas del cliente admiten hasta 2000 caracteres.' using errcode='22023'; end if;
  if v_phone is not null then
    perform pg_advisory_xact_lock(hashtextextended('client-contact-phone:'||public.search_phone_digits(v_phone),0));
  end if;
  select * into v_old from public.clients where id=p_client_id for update;
  if not found then raise exception 'El cliente ya no está disponible.' using errcode='22023'; end if;
  if v_old.updated_at is distinct from p_expected_updated_at then
    raise exception 'La ficha del cliente cambió mientras la editabas. Recarga la ficha y revisa los datos antes de guardar.' using errcode='40001'; end if;
  if v_phone is not null and exists(select 1 from public.clients c where c.id<>p_client_id
    and public.search_phone_digits(c.phone)=public.search_phone_digits(v_phone)) then
    raise exception 'El teléfono ya pertenece a otro cliente. Revisa la ficha existente antes de guardar.' using errcode='23505'; end if;
  if (v_old.full_name,v_old.phone,v_old.notes) is not distinct from (v_name,v_phone,v_notes) then
    v_new := v_old;
  else
    v_extra := case when jsonb_typeof(v_old.extra_fields)='object' then v_old.extra_fields else '{}'::jsonb end;
    v_history := case when jsonb_typeof(v_extra->'contact_changes_v1')='array' then v_extra->'contact_changes_v1' else '[]'::jsonb end;
    v_history := v_history || jsonb_build_array(jsonb_build_object('at',now(),'actor_user_id',auth.uid(),
      'source','master_ops','before',jsonb_build_object('full_name',v_old.full_name,'phone',v_old.phone,'notes',v_old.notes),
      'after',jsonb_build_object('full_name',v_name,'phone',v_phone,'notes',v_notes)));
    select jsonb_agg(value order by ord) into v_history from (
      select value,ord from jsonb_array_elements(v_history) with ordinality as h(value,ord) order by ord desc limit 20
    ) recent;
    update public.clients set full_name=v_name,phone=v_phone,notes=v_notes,
      extra_fields=jsonb_set(v_extra,'{contact_changes_v1}',v_history) where id=p_client_id returning * into v_new;
    if not found then raise exception 'No se pudo guardar el cliente. Recarga la ficha.' using errcode='42501'; end if;
  end if;
  return jsonb_build_object('id',v_new.id,'full_name',v_new.full_name,'phone',v_new.phone,'notes',v_new.notes,
    'updated_at',v_new.updated_at,'client_type',v_new.client_type,'is_active',v_new.is_active);
end $$;
revoke all on function public.master_update_client_contact_v1(bigint,text,text,text,timestamptz) from public,anon,service_role;
grant execute on function public.master_update_client_contact_v1(bigint,text,text,text,timestamptz) to authenticated;
comment on function public.master_update_client_contact_v1(bigint,text,text,text,timestamptz) is
  'Authenticated Master/Admin contact correction only. Preserves classification, assignment, money and order snapshots; bounded contact audit in clients.extra_fields.';
commit;
