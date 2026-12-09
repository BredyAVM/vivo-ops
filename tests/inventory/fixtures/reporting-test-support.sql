-- Minimal report dependencies; execute the complete production report function.
alter table profiles add column full_name text;
alter table inventory_items add column inventory_kind text default 'finished_stock',
 add column availability_mode text default 'stock', add column low_stock_threshold numeric,
 add column low_stock_inclusive boolean default true, add column target_stock_units numeric,
 add column primary_count_frequency text, add column primary_count_role text;
alter table inventory_planned_flows add column capture_details jsonb default '{}';
create table inventory_counts(id bigint primary key,count_kind text,status text,responsible_role text,due_at timestamptz,
 submitted_at timestamptz,reviewed_at timestamptz,created_at timestamptz,created_by_user_id uuid,reviewed_by_user_id uuid);
create table inventory_count_lines(id bigint,inventory_count_id bigint,inventory_item_id bigint,line_status text,
 expected_quantity_units numeric,counted_quantity_units numeric,difference_quantity_units numeric,counted_at timestamptz,counted_by_user_id uuid);
create table inventory_alerts(inventory_item_id bigint,severity text,requires_action boolean,status text);
create function inventory_cutover_mode_v1() returns text language sql as $$select 'canonical'::text$$;
create function app_private.inventory_effective_capacity_v1(bigint,timestamptz,bigint[]) returns numeric language sql as $$select current_stock_units from public.inventory_items where id=$1$$;
