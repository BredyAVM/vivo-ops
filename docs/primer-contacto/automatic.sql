-- B2. Install with the private, RLS-protected order_first_contact_v1 table
-- (PK order_id) and contact_switch_v1. No backfill or order updates.
create function app_private.capture_automatic_order_contact_v1()
returns trigger
language plpgsql
security definer
set search_path = ''
as $automatic$
declare
  actor uuid;
  entry_team text;
begin
  -- Concurrent orders share this lock. Disabling waits for the active
  -- transaction, so no automatic capture can arrive after shutdown.
  perform 1 from app_private.contact_switch_v1 where enabled for share;
  if not found then
    return new;
  end if;

  -- Advisor RPCs can be called by multi-role staff. Their answer belongs
  -- to the advisor command. Events and imports are separate workflows.
  if coalesce(new.order_number, '') !~ '^VO-[0-9]{8}-[0-9]{4,}$'
     or new.extra_fields ?| array['event_budget','event_extension']
     or new.extra_fields #> '{ui,quote_only}' is distinct from 'false'::jsonb then
    return new;
  end if;
  actor := auth.uid();
  if actor is null or actor is distinct from new.created_by_user_id then
    return new;
  end if;

  -- Match Counter's server-generated snapshot, including a Master using
  -- Counter. Never read an initiator or a team supplied by the client.
  if new.extra_fields ? 'counter' then
    if new.extra_fields #> '{counter,quick_sale}' is distinct from 'true'::jsonb
       or new.extra_fields #>> '{counter,operator_user_id}' is distinct from actor::text
       or new.extra_fields #>> '{counter,attribution}' is distinct from 'counter'
       or new.attributed_advisor_id is not null
       or new.source::text is distinct from 'walk_in'
       or coalesce(new.status::text, '') not in ('created','confirmed') then
      return new;
    end if;
    entry_team := 'counter';
  elsif new.status::text = 'created'
        and new.source::text in ('advisor','master','walk_in')
        and new.attributed_advisor_id is not null then
    -- A delegated Master order keeps the commercial advisor unchanged.
    entry_team := 'master';
  else
    return new;
  end if;

  if exists (
    select 1
      from public.profiles p
      join public.user_roles ur on ur.user_id = p.id
     where p.id = actor and p.is_active
       and (ur.role::text in ('master','admin')
            or (entry_team = 'counter' and ur.role::text = 'counter'))
  ) then
    insert into app_private.order_first_contact_v1
      (order_id, client_id, actor_id, advisor_id, team, source, initiator)
    values
      (new.id, new.client_id, actor, new.attributed_advisor_id,
       entry_team, 'automatic', 'client')
    on conflict (order_id) do nothing;
  end if;
  return new;
end;
$automatic$;

revoke all on function app_private.capture_automatic_order_contact_v1()
  from public, anon, authenticated, service_role;

create trigger capture_automatic_order_contact_v1
after insert on public.orders
for each row when (new.advisor_creation_idempotency_key is null)
execute function app_private.capture_automatic_order_contact_v1();
