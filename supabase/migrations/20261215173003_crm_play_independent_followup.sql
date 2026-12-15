-- Keep one short-lived correction token per member. Immutable event history remains intact.
create table app_private.crm_outreach_undo (
  member_id bigint primary key references public.crm_play_members(id) on delete cascade,
  actor_id uuid not null, token uuid not null default gen_random_uuid(),
  kind text not null, previous_values jsonb not null, recorded_at timestamptz not null
);
alter table app_private.crm_outreach_undo enable row level security;
revoke all on app_private.crm_outreach_undo from public, anon, authenticated;

alter table public.crm_plays add column greeting_template text
  check (char_length(greeting_template) between 1 and 500);

create function app_private.crm_guard_greeting_v1() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='INSERT' then
    if new.copied_from_play_id is not null and new.greeting_template is null then
      select greeting_template into new.greeting_template from public.crm_plays where id=new.copied_from_play_id;
    end if;
  elsif old.status <> 'draft' and new.greeting_template is distinct from old.greeting_template
    and coalesce(pg_catalog.current_setting('app.crm_play_amendment_context',true),'') <> 'message' then
    raise exception 'Modifica el saludo desde los ajustes de la jugada publicada.';
  end if;
  return new;
end;
$$;
revoke all on function app_private.crm_guard_greeting_v1() from public,anon,authenticated;
create trigger crm_play_greeting_guard before insert or update of greeting_template on public.crm_plays
  for each row execute function app_private.crm_guard_greeting_v1();

create or replace function app_private.crm_amend_play_message_v2(
  p_play_id bigint,
  p_message_template text,
  p_advisor_guidance text,
  p_reason text,
  p_greeting_template text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
  caller_role text := coalesce(auth.jwt() ->> 'role', '');
  play_row public.crm_plays%rowtype;
  actor_id uuid;
  clean_message text := nullif(btrim(coalesce(p_message_template, '')), '');
  clean_guidance text := nullif(btrim(coalesce(p_advisor_guidance, '')), '');
  clean_greeting text := nullif(btrim(p_greeting_template), '');
  clean_reason text := btrim(coalesce(p_reason, ''));
  changed_at timestamptz := pg_catalog.now();
begin
  if caller_role <> 'service_role'
    and (caller_id is null or not coalesce(public.is_master_or_admin(),false)) then
    raise exception 'Master or admin access is required to amend a CRM play'
      using errcode = '42501';
  end if;
  if length(clean_reason) not between 3 and 500 then
    raise exception 'Explain the reason in 3 to 500 characters' using errcode = '22023';
  end if;
  if length(coalesce(clean_message, '')) > 6000
    or length(coalesce(clean_guidance, '')) > 4000 then
    raise exception 'The message or advisor guidance is too long' using errcode = '22023';
  end if;

  select play.* into play_row
  from public.crm_plays play
  where play.id = p_play_id
  for update;

  if play_row.id is null then
    raise exception 'CRM play does not exist' using errcode = 'P0002';
  end if;
  if play_row.status not in ('frozen', 'active', 'paused') then
    raise exception 'Only a confirmed current play can be amended' using errcode = '55000';
  end if;
  if play_row.ends_at is not null and play_row.ends_at <= changed_at then
    raise exception 'An expired play cannot be amended' using errcode = '55000';
  end if;
  if clean_greeting is not distinct from play_row.greeting_template
    and clean_message is not distinct from play_row.message_template
    and clean_guidance is not distinct from play_row.advisor_guidance then
    raise exception 'The message and guidance have no changes' using errcode = '22023';
  end if;

  actor_id := coalesce(caller_id, play_row.created_by_user_id);
  perform pg_catalog.set_config('app.crm_play_amendment_context', 'message', true);

  update public.crm_plays play
  set
    greeting_template = clean_greeting,
    message_template = clean_message,
    advisor_guidance = clean_guidance
  where play.id = p_play_id;

  insert into public.crm_play_amendments (
    play_id, amendment_type, previous_values, new_values, reason,
    created_by_user_id, created_at
  ) values (
    p_play_id,
    'message_updated',
    pg_catalog.jsonb_build_object(
      'greeting_template', play_row.greeting_template,
      'message_template', play_row.message_template,
      'advisor_guidance', play_row.advisor_guidance
    ),
    pg_catalog.jsonb_build_object(
      'greeting_template', clean_greeting,
      'message_template', clean_message,
      'advisor_guidance', clean_guidance
    ),
    clean_reason,
    actor_id,
    changed_at
  );

  perform app_private.crm_refresh_published_play_summary_v1(p_play_id);

  return pg_catalog.jsonb_build_object('play_id', p_play_id, 'changed_at', changed_at);
end;
$$;


revoke all on function app_private.crm_amend_play_message_v2(bigint,text,text,text,text) from public,anon;
grant execute on function app_private.crm_amend_play_message_v2(bigint,text,text,text,text) to authenticated,service_role;
create function public.crm_amend_play_message_v2(p_play_id bigint,p_message_template text,p_advisor_guidance text,p_reason text,p_greeting_template text)
returns jsonb language sql security invoker set search_path='' as $$
  select app_private.crm_amend_play_message_v2($1,$2,$3,$4,$5);
$$;
revoke all on function public.crm_amend_play_message_v2(bigint,text,text,text,text) from public,anon;
grant execute on function public.crm_amend_play_message_v2(bigint,text,text,text,text) to authenticated,service_role;

-- Sending a proposal alone never proves a reply. The existing delivery trigger still
-- confirms all three milestones when the benefit is redeemed.
create or replace function public.crm_record_play_member_action_v3(
  p_play_member_id bigint,
  p_action text,
  p_note text default null,
  p_follow_up_at timestamptz default null,
  p_channel text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
  normalized_action text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_action, '')));
  normalized_note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  normalized_channel text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_channel, ''))), '');
  member_row public.crm_play_members%rowtype;
  play_status text;
  play_starts_at timestamptz;
  play_ends_at timestamptz;
  action_time timestamptz := pg_catalog.now();
  milestone text;
  old_status text;
  milestone_status text;
  missing_contact boolean;
  missing_response boolean;
  previous_member public.crm_play_members%rowtype;
  saved app_private.crm_outreach_undo%rowtype;
  missing_launch boolean;
  result jsonb;
begin
  if caller_id is null then
    raise exception 'Authentication is required for CRM follow-up'
      using errcode = '42501';
  end if;

  if p_play_member_id is null or p_play_member_id <= 0 then
    raise exception 'A valid play member is required'
      using errcode = '22023';
  end if;

  if normalized_action not in (
    'contact', 'follow_up', 'responded', 'launched', 'accepted', 'converted',
    'not_interested', 'unreachable', 'not_applicable', 'closed', 'note', 'later', 'undo_outreach', 'clear_launch', 'clear_response', 'clear_contact'
  ) then
    raise exception 'Unsupported CRM follow-up action'
      using errcode = '22023';
  end if;

  if normalized_channel is not null
    and normalized_channel not in ('whatsapp', 'call', 'in_person', 'other')
  then
    raise exception 'Unsupported contact channel'
      using errcode = '22023';
  end if;

  if normalized_note is not null and length(normalized_note) > 2000 then
    raise exception 'The follow-up note is too long'
      using errcode = '22023';
  end if;

  if normalized_action = 'follow_up' and p_follow_up_at is null then
    raise exception 'A follow-up date is required'
      using errcode = '22023';
  end if;

  if p_follow_up_at is not null and p_follow_up_at <= action_time then
    raise exception 'The follow-up date must be in the future'
      using errcode = '22023';
  end if;

  if p_follow_up_at is not null and normalized_action not in ('contact', 'follow_up') then
    raise exception 'A follow-up date is only valid for contact or follow-up actions'
      using errcode = '22023';
  end if;

  select member.*
  into member_row
  from public.crm_play_members member
  where member.id = p_play_member_id
  for update;

  if member_row.id is null then
    raise exception 'CRM play member does not exist'
      using errcode = 'P0002';
  end if;

  select play.status, play.starts_at, play.ends_at
  into play_status, play_starts_at, play_ends_at
  from public.crm_plays play
  where play.id = member_row.play_id;

  if member_row.advisor_id_snapshot is distinct from caller_id
    and not coalesce(public.is_master_or_admin(), false) then
    raise exception 'This CRM follow-up belongs to another advisor'
      using errcode = '42501';
  end if;

  if member_row.benefit_status = 'redeemed' then
    raise exception 'The play benefit was already delivered; manual follow-up is closed'
      using errcode = '55000';
  end if;

  if play_status is distinct from 'active'
    or (play_starts_at is not null and action_time < play_starts_at)
    or (play_ends_at is not null and action_time >= play_ends_at)
  then
    raise exception 'The CRM play is not active for follow-up'
      using errcode = '55000';
  end if;

  if member_row.workflow_status = 'removed' then
    raise exception 'A removed CRM play member cannot receive follow-up'
      using errcode = '55000';
  end if;

  if member_row.benefit_status <> 'available' or member_row.workflow_status in ('closed','not_applicable') then
    raise exception 'El seguimiento está cerrado o el beneficio ya se reservó.' using errcode='55000';
  end if;

  if normalized_action in ('clear_launch','clear_response','clear_contact') then
    if member_row.workflow_status='converted' then raise exception 'El seguimiento ya se cerró.'; end if;
    if normalized_note is null or length(normalized_note) not between 3 and 500 then
      raise exception 'Indica el motivo de la corrección (3 a 500 caracteres).';
    end if;
    if exists(select 1 from public.crm_play_redemptions where play_member_id=p_play_member_id and status in ('reserved','redeemed')) then
      raise exception 'No puedes desmarcar una gestión con beneficio reservado o entregado.';
    end if;
    if normalized_action='clear_contact' and (member_row.play_launched_at is not null or member_row.responded_at is not null) then
      raise exception 'Primero corrige la propuesta y la respuesta.';
    end if;
    if (normalized_action='clear_contact' and member_row.contacted_at is null)
      or (normalized_action='clear_launch' and member_row.play_launched_at is null)
      or (normalized_action='clear_response' and member_row.responded_at is null) then
      raise exception 'Ese paso ya está desmarcado.';
    end if;
    milestone_status := case
      when normalized_action='clear_contact' then 'pending'
      when normalized_action='clear_response' and member_row.workflow_status <> 'responded' then member_row.workflow_status
      when normalized_action='clear_launch' and member_row.responded_at is not null then 'responded'
      else 'contacted' end;
    update public.crm_play_members set
      workflow_status=milestone_status,
      contacted_at=case when normalized_action='clear_contact' then null else contacted_at end,
      last_contact_at=case when normalized_action='clear_contact' then null else last_contact_at end,
      last_contact_channel=case when normalized_action='clear_contact' then null else last_contact_channel end,
      contact_attempt_count=case when normalized_action='clear_contact' then 0 else contact_attempt_count end,
      responded_at=case when normalized_action='clear_response' then null else responded_at end,
      play_launched_at=case when normalized_action='clear_launch' then null else play_launched_at end,
      accepted_at=case when normalized_action='clear_launch' then null else accepted_at end,
      next_follow_up_at=case when normalized_action='clear_response' then next_follow_up_at else null end,
      last_event_at=action_time
    where id=p_play_member_id;
    delete from app_private.crm_outreach_undo where member_id=p_play_member_id;
    insert into public.crm_play_member_events(play_member_id,event_type,from_status,to_status,note,actor_user_id,created_at)
    values(p_play_member_id,'note',member_row.workflow_status,milestone_status,
      'Se desmarcó ' || case normalized_action when 'clear_launch' then 'la propuesta' when 'clear_response' then 'la respuesta' else 'el saludo' end || '. Motivo: ' || normalized_note,
      caller_id,action_time);
    return pg_catalog.jsonb_build_object('client_id',member_row.client_id);
  end if;

  if normalized_action = 'undo_outreach' then
    select * into saved from app_private.crm_outreach_undo where member_id=p_play_member_id;
    if not found or saved.actor_id is distinct from caller_id
      or saved.token::text is distinct from normalized_note
      or saved.recorded_at < action_time - interval '10 minutes'
      or saved.recorded_at is distinct from member_row.last_event_at
      or saved.recorded_at is distinct from member_row.updated_at
    then
      raise exception 'No se puede deshacer. Revisa el último movimiento de la ficha.' using errcode='55000';
    end if;
    previous_member := pg_catalog.jsonb_populate_record(null::public.crm_play_members,saved.previous_values);
    update public.crm_play_members set
      workflow_status=previous_member.workflow_status,
      contacted_at=previous_member.contacted_at, play_launched_at=previous_member.play_launched_at,
      responded_at=previous_member.responded_at, last_contact_at=previous_member.last_contact_at,
      last_contact_channel=previous_member.last_contact_channel, contact_attempt_count=previous_member.contact_attempt_count,
      next_follow_up_at=previous_member.next_follow_up_at, last_event_at=action_time
    where id=p_play_member_id;
    insert into public.crm_play_member_events(play_member_id,event_type,from_status,to_status,note,actor_user_id,created_at)
    values(p_play_member_id,'note',member_row.workflow_status,previous_member.workflow_status,
      'Corrección del asesor. Se deshizo el registro de ' || case saved.kind when 'contact' then 'saludo' when 'responded' then 'respuesta' else 'propuesta' end || '.',caller_id,action_time);
    delete from app_private.crm_outreach_undo where member_id=p_play_member_id;
    return pg_catalog.jsonb_build_object('client_id',member_row.client_id);
  end if;

  if normalized_action = 'later' then
    if member_row.play_launched_at is null then
      raise exception 'Primero registra la propuesta.' using errcode='55000';
    end if;
    if member_row.workflow_status <> 'follow_up_scheduled' or member_row.next_follow_up_at is not null then
      update public.crm_play_members set workflow_status='follow_up_scheduled',next_follow_up_at=null,
        last_event_at=action_time where id=p_play_member_id;
      insert into public.crm_play_member_events(play_member_id,event_type,from_status,to_status,note,actor_user_id,created_at)
      values(p_play_member_id,'note',member_row.workflow_status,'follow_up_scheduled','El cliente prefiere más tarde.',caller_id,action_time);
    end if;
    return pg_catalog.jsonb_build_object('client_id',member_row.client_id);
  end if;

  milestone := case
    when normalized_action = 'contact' then 'contact'
    when normalized_action = 'responded' then 'responded'
    when normalized_action in ('launched', 'accepted', 'converted', 'not_interested') then 'launched'
    else null
  end;

  if milestone is not null then
    old_status := member_row.workflow_status;
    missing_contact := member_row.contacted_at is null;
    missing_response := milestone = 'responded'
      and member_row.responded_at is null;
    missing_launch := milestone = 'launched'
      and member_row.play_launched_at is null;

    milestone_status := case
      when milestone in ('contact','launched')
        and old_status = 'pending'
        then 'contacted'
      when milestone = 'responded'
        and old_status in ('pending', 'contacted', 'unreachable')
        then 'responded'
      else old_status
    end;

    if missing_contact or missing_response or missing_launch then
      if normalized_action in ('contact','responded','launched') and normalized_note is null and p_follow_up_at is null then
        insert into app_private.crm_outreach_undo(member_id,actor_id,kind,previous_values,recorded_at)
        values(p_play_member_id,caller_id,normalized_action,pg_catalog.jsonb_build_object(
          'workflow_status',member_row.workflow_status, 'contacted_at',member_row.contacted_at,
          'play_launched_at',member_row.play_launched_at, 'responded_at',member_row.responded_at,
          'last_contact_at',member_row.last_contact_at, 'last_contact_channel',member_row.last_contact_channel,
          'contact_attempt_count',member_row.contact_attempt_count, 'next_follow_up_at',member_row.next_follow_up_at
        ),action_time)
        on conflict(member_id) do update set actor_id=excluded.actor_id,kind=excluded.kind,
          token=excluded.token,previous_values=excluded.previous_values,recorded_at=excluded.recorded_at
        returning * into saved;
      end if;
      update public.crm_play_members member
      set
        workflow_status = milestone_status,
        contacted_at = coalesce(member.contacted_at, action_time),
        responded_at = case
          when milestone = 'responded'
            then coalesce(member.responded_at, action_time)
          else member.responded_at
        end,
        play_launched_at = case
          when milestone = 'launched'
            then coalesce(member.play_launched_at, action_time)
          else member.play_launched_at
        end,
        last_contact_at = action_time,
        contact_attempt_count = case
          when member.contacted_at is null
            then greatest(member.contact_attempt_count, 1)
          else member.contact_attempt_count
        end,
        last_contact_channel = coalesce(normalized_channel, member.last_contact_channel),
        next_follow_up_at = case
          when old_status = 'follow_up_scheduled' then member.next_follow_up_at
          when milestone = 'contact' then p_follow_up_at
          else null
        end,
        last_note = coalesce(normalized_note, member.last_note),
        last_event_at = action_time
      where member.id = p_play_member_id;

      if missing_contact then
        insert into public.crm_play_member_events (
          play_member_id, event_type, from_status, to_status, channel,
          note, follow_up_at, actor_user_id, created_at
        ) values (
          p_play_member_id,
          'contact',
          old_status,
          milestone_status,
          normalized_channel,
          case
            when normalized_action = 'contact' then normalized_note
            else 'Contacto inferido automáticamente por un hito posterior.'
          end,
          case when milestone = 'contact' then p_follow_up_at else null end,
          caller_id,
          action_time
        );
      end if;

      if missing_response then
        insert into public.crm_play_member_events (
          play_member_id, event_type, from_status, to_status, channel,
          note, actor_user_id, created_at
        ) values (
          p_play_member_id,
          'responded',
          old_status,
          milestone_status,
          normalized_channel,
          normalized_note,
          caller_id,
          action_time
        );
      end if;

      if missing_launch then
        insert into public.crm_play_member_events (
          play_member_id, event_type, from_status, to_status, channel,
          note, actor_user_id, created_at
        ) values (
          p_play_member_id,
          'launched',
          old_status,
          milestone_status,
          normalized_channel,
          case
            when normalized_action = 'launched' then normalized_note
            else pg_catalog.concat('Lanzamiento inferido al registrar el resultado: ', normalized_action, '.')
          end,
          caller_id,
          action_time
        );
      end if;
    end if;

    if normalized_action in ('contact', 'responded', 'launched') then
      select pg_catalog.jsonb_build_object(
        'id', member.id,
        'undo_token', saved.token,
        'play_id', member.play_id,
        'client_id', member.client_id,
        'workflow_status', member.workflow_status,
        'contact_attempt_count', member.contact_attempt_count,
        'contacted_at', member.contacted_at,
        'responded_at', member.responded_at,
        'play_launched_at', member.play_launched_at,
        'last_contact_at', member.last_contact_at,
        'next_follow_up_at', member.next_follow_up_at,
        'last_event_at', member.last_event_at
      )
      into result
      from public.crm_play_members member
      where member.id = p_play_member_id;

      return result;
    end if;
  end if;

  result := public.crm_record_play_member_action_v1(
    p_play_member_id,
    normalized_action,
    normalized_note,
    p_follow_up_at,
    normalized_channel
  );

  return result;
end;
$$;


revoke all on function public.crm_record_play_member_action_v3(bigint,text,text,timestamptz,text) from public,anon;
grant execute on function public.crm_record_play_member_action_v3(bigint,text,text,timestamptz,text) to authenticated,service_role;
comment on function public.crm_record_play_member_action_v3(bigint,text,text,timestamptz,text)
is 'Explicit greeting responses, independent proposals, reactions and audited last outreach correction.';
-- Joining a real order is evidence of the conversation. Release or cancellation
-- only affects the benefit. This routine never edits the order or the charges.
create function app_private.crm_record_order_outreach_v1(reservation_id bigint)
returns void language plpgsql security invoker set search_path='' as $$
declare
  r public.crm_play_redemptions%rowtype;
  m public.crm_play_members%rowtype;
  occurred timestamptz;
  who uuid;
  before_context text := coalesce(current_setting('app.crm_benefit_lifecycle_context',true),'');
begin
  select * into r from public.crm_play_redemptions where id=reservation_id and status='reserved';
  if not found then return; end if;
  select member.* into m from public.crm_play_members member
    join public.crm_plays p on p.id=member.play_id
    join public.orders o on o.id=r.order_id and o.client_id=member.client_id
    where member.id=r.play_member_id and p.status in ('active','paused')
      and member.workflow_status <> 'removed' and o.status not in ('cancelled','delivered')
    for update of member;
  if not found or (m.contacted_at is not null and m.responded_at is not null and m.play_launched_at is not null) then return; end if;
  occurred := coalesce(r.reserved_at,r.created_at,now());
  who := coalesce(r.reserved_by_user_id,auth.uid(),m.advisor_id_snapshot);
  if who is null then return; end if;
  perform set_config('app.crm_benefit_lifecycle_context','off',true);
  update public.crm_play_members set
    workflow_status=case when workflow_status in ('pending','contacted','unreachable') then 'responded' else workflow_status end,
    contacted_at=coalesce(contacted_at,occurred), responded_at=coalesce(responded_at,occurred),
    play_launched_at=coalesce(play_launched_at,occurred), last_contact_at=greatest(last_contact_at,occurred),
    contact_attempt_count=greatest(contact_attempt_count,1),last_event_at=greatest(last_event_at,occurred)
  where id=m.id;
  perform set_config('app.crm_benefit_lifecycle_context',before_context,true);
  delete from app_private.crm_outreach_undo where member_id=m.id;
  insert into public.crm_play_member_events(play_member_id,event_type,from_status,to_status,note,actor_user_id,created_at)
  values(m.id,'note',m.workflow_status,case when m.workflow_status in ('pending','contacted','unreachable') then 'responded' else m.workflow_status end,
    'Seguimiento completado por el beneficio reservado en el pedido #' || r.order_id::text ||
    '. La aplicación se confirma al entregar.',who,occurred);
end;
$$;
revoke all on function app_private.crm_record_order_outreach_v1(bigint) from public,anon,authenticated;

create function app_private.crm_outreach_on_reservation_v1()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  perform app_private.crm_record_order_outreach_v1(new.id);
  return new;
end;
$$;
revoke all on function app_private.crm_outreach_on_reservation_v1() from public,anon,authenticated;
create trigger crm_outreach_on_reservation after insert or update of status on public.crm_play_redemptions
  for each row when (new.status='reserved') execute function app_private.crm_outreach_on_reservation_v1();

-- Reconcile only still-reserved orders on current campaigns. No historical replay.
do $$
declare rid bigint;
begin
  for rid in select r.id from public.crm_play_redemptions r
    join public.crm_play_members m on m.id=r.play_member_id
    join public.crm_plays p on p.id=m.play_id
    where r.status='reserved' and p.status='active' and (p.ends_at is null or p.ends_at > now())
      and (m.contacted_at is null or m.responded_at is null or m.play_launched_at is null)
    order by r.id
  loop
    perform app_private.crm_record_order_outreach_v1(rid);
  end loop;
end;
$$;

-- Read current milestones, not superseded immutable events. The aggregate
-- and per-advisor reports now share the same source. No history is rewritten.
do $monitor$
declare
  fn regprocedure := to_regprocedure('public.crm_get_play_monitor_summary_v3(bigint)');
  src text;
  old_expression text := $old$coalesce(
        member_row.responded_at,
        min(event_row.created_at) filter (where event_row.event_type = 'responded')
      ) as responded_at,
      min(event_row.created_at) filter (
        where event_row.event_type in (
          'contact', 'unreachable', 'responded', 'accepted', 'converted'
        )
      ) as launched_at$old$;
begin
  if fn is not null then
    src:=pg_get_functiondef(fn);
    if position(old_expression in src)=0 then raise exception 'Review CRM monitor fallback before upgrade'; end if;
    execute replace(src,old_expression,'member_row.responded_at, member_row.play_launched_at as launched_at');
  end if;
end;
$monitor$;
