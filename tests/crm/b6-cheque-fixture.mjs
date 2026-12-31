import {readFileSync,readdirSync} from 'node:fs';

const read=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8').replaceAll('\r','');
const files=readdirSync(new URL('../../supabase/migrations/',import.meta.url));
const sql=prefix=>read('supabase/migrations/'+files.find(n=>n.startsWith(prefix)));
const extract=(s,start,end)=>{const i=s.indexOf(start),j=s.indexOf(end,i);
  if(i<0||j<0)throw Error(start);return s.slice(i,j+end.length);};

// Minimal schema projection only. The proposed B5 cheque and successful
// redemption examples below are synthetic evidence, not activation or checkout.
// Only financial RPC output is supplied, not the bank/settlement engine.
const schema=`
create schema app_private; create schema auth;
create role anon;create role authenticated;create role service_role;
grant usage on schema app_private to authenticated,anon,service_role;
create function auth.uid() returns uuid language sql as $$select '00000000-0000-4000-8000-000000000001'::uuid$$;
create table profiles(id uuid,is_active boolean);
create table user_roles(user_id uuid,role text);
insert into profiles values(auth.uid(),true);
insert into user_roles values(auth.uid(),'advisor');
create table clients(id bigint,primary_advisor_id uuid,advisor_assignment_updated_at timestamptz,is_active boolean);
insert into clients values(1,auth.uid(),now()-interval '25 days',true);
create table products(id bigint,name text,sku text,type text,extra_fields jsonb default '{}');
insert into products values(1,'Producto','PRODUCT','product','{}'),(2,'Bebida','BEV','product','{}'),
 (3,'Hamburguesa','BURGER','product','{"commercial_brand":"muerdeme"}'),(4,'Delivery zona 1','DEL_1','service','{}');
create table orders(id bigint primary key,client_id bigint,created_at timestamptz,status text,total_usd numeric,
  extra_fields jsonb default '{}',source text default 'advisor',attributed_advisor_id uuid default auth.uid());
create table order_items(id bigint primary key,order_id bigint,product_id bigint,line_total_usd numeric,
  crm_play_member_id bigint,reward_grant_id bigint,crm_coupon_discount_usd numeric,qty numeric default 1,
  crm_coupon_source_currency text,crm_coupon_source_amount numeric);
create table order_events(order_id bigint,event text,created_at timestamptz);
create table money_movements(order_id bigint,confirmed_at timestamptz,amount_usd_equivalent numeric,
 status text default 'confirmed',direction text default 'inflow',movement_type text default 'order_payment');
create table commercial_vivo_order_facts(client_id bigint,fact_origin text,event_kind text,net_total_usd numeric);
create table order_balance_adjustments_v1(order_id bigint);
create table mock_balance(order_id bigint primary key,confirmed_paid_usd numeric default 0,
 payment_status text default 'unpaid',pending_reports_count int default 0,voided_movements_count int default 0);
create function public.get_order_financial_state(bigint,date default null,numeric default null)
returns table(order_id bigint,total_usd numeric,order_status text,payment_status text,pending_usd numeric,confirmed_paid_usd numeric,
 voided_movements_count int,pending_reports_count int,client_fund_used_usd numeric,overpaid_usd numeric)
language sql stable as $$
 select o.id,o.total_usd,o.status,b.payment_status,o.total_usd-b.confirmed_paid_usd,b.confirmed_paid_usd,
   b.voided_movements_count,b.pending_reports_count,0::numeric,0::numeric
 from public.orders o join public.mock_balance b on b.order_id=o.id where o.id=$1
$$;
create table crm_play_members(id bigint,client_id bigint,play_id bigint,advisor_id_snapshot uuid,workflow_status text,created_at timestamptz);
create table crm_plays(id bigint,status text,starts_at timestamptz,ends_at timestamptz,rules_snapshot jsonb,
 purchase_requirement_mode text,minimum_order_amount_usd numeric,benefit_recurrence_mode text,benefit_stack_policy text);
create table crm_play_redemptions(order_id bigint,play_member_id bigint,order_item_id bigint,reserved_at timestamptz,
 status text,redeemed_at timestamptz,benefit_credit_usd numeric,benefit_value_usd numeric,advisor_charge_usd numeric,company_cost_usd numeric,
 product_id bigint,quantity numeric,coupon_source_currency text,coupon_source_amount numeric);
create table app_private.crm_b6_play_v1(play_id bigint,draft uuid,group_key text,brand text,kind text);
create table app_private.crm_b6_batch_v1(draft uuid,revision int,locked_at timestamptz,first_day date,per_day int);
create table app_private.crm_group_history_v1(id uuid,version int,cut_id uuid,plan jsonb,assignments jsonb);
create table app_private.crm_group_cuts_v1(cut_id uuid,generated_at timestamptz,source jsonb,audience jsonb);
create table app_private.crm_b6_switch_v1(enabled boolean);
create table app_private.crm_b4_work_v1(mid bigint,advisor uuid,contact_only boolean,sent boolean,finished boolean,closed boolean);
create table app_private.crm_b4_history_v1(mid bigint,actor uuid,step text,at_time timestamptz);
insert into app_private.crm_b6_switch_v1 values(true);
insert into crm_plays values(10,'active',now()-interval '4 days',now()+interval '10 days',
 '{"b6":true,"b6_brand":"vivo","b6_contact_only":false,"play_type":"new_client"}','minimum_order',15,'once','one_per_order');
insert into crm_play_members values(100,1,10,auth.uid(),'pending',now()-interval '3 days');
insert into app_private.crm_b6_play_v1 values(10,gen_random_uuid(),'X','vivo','benefit');
insert into app_private.crm_b6_batch_v1 select draft,2,now()-interval '3 days',current_date,40 from app_private.crm_b6_play_v1;
insert into app_private.crm_group_history_v1 select draft,2,gen_random_uuid(),
 '{"groups":[{"id":"X","kind":"benefit","benefits":[],"cheque":{"version":1,"kind":"new_client","valueCents":400,"minimumCents":1500}}]}',
 '[{"clientId":1,"groupId":"X"}]' from app_private.crm_b6_batch_v1;
insert into app_private.crm_group_cuts_v1 select cut_id,now()-interval '4 days',
 '{"definition":{"brand":"vivo","kind":"new_client"}}',jsonb_build_array(jsonb_build_object('clientId',1,'advisorId',auth.uid()))
 from app_private.crm_group_history_v1;
insert into app_private.crm_b4_work_v1 values(100,auth.uid(),false,true,true,false);
insert into app_private.crm_b4_history_v1 values(100,auth.uid(),'launched',now()-interval '2 days');
insert into orders(id,client_id,created_at,status,total_usd) values
 (1,1,now()-interval '9 days','delivered',10),(2,1,now()-interval '1 day','confirmed',27);
insert into order_items(id,order_id,product_id,line_total_usd) values(1,1,1,10),(2,2,1,13),(3,2,2,2),(4,2,3,9),(5,2,4,3);
insert into mock_balance(order_id,confirmed_paid_usd,payment_status) values(1,10,'paid'),(2,0,'unpaid');
insert into order_events values(1,'delivered',now()-interval '7 days');
insert into money_movements(order_id,amount_usd_equivalent,confirmed_at) values(1,10,now()-interval '6 days');
`;

export async function installCheque(db){
 const minimum=sql('20261006141222');
 await db.exec(schema);
 await db.exec(extract(minimum,'create function app_private.crm_is_delivery_product_v1','$$;')+
   extract(minimum,'create function app_private.crm_paid_products_subtotal_v1','$$;')+
   extract(sql('20261202154034'),'do $minimum$','$minimum$;')+
   extract(read('docs/grupos-tareas/handoff.sql'),'create function app_private.crm_b6_queue_v1','$$;'));
 await db.exec(read('docs/grupos-tareas/cheque.sql'));
}
export const lc=`
 update crm_plays set rules_snapshot=jsonb_set(rules_snapshot,'{play_type}','"reconnect"');
 update app_private.crm_group_history_v1 set plan=jsonb_set(plan,'{groups,0,cheque,kind}','"reconnect"');
 update app_private.crm_group_cuts_v1 set source=jsonb_set(source,'{definition,kind}','"reconnect"');`;
export const complete=`
 update orders set status='delivered' where id=2;
 insert into order_events values(2,'delivered',now()-interval '1 hour');
 insert into money_movements(order_id,amount_usd_equivalent,confirmed_at)
 select 2,total_usd,now()-interval '2 hours' from orders where id=2;
 update mock_balance set payment_status='paid',confirmed_paid_usd=(select total_usd from orders where id=2) where order_id=2;`;
// Separate reconciliation case: an additional USD 4 product bears the
// simulated credit. Only the other independently paid USD 15 qualify.
export const receipt=(cents=400)=>`
 update orders set total_usd=31-${cents}/100.0 where id=2;
 insert into order_items(id,order_id,product_id,line_total_usd,crm_play_member_id,crm_coupon_discount_usd,
   crm_coupon_source_currency,crm_coupon_source_amount)
 values(6,2,1,4-${cents}/100.0,100,${cents}/100.0,'USD',4);
 insert into crm_play_redemptions values(2,100,6,now()-interval '4 hours','redeemed',now()-interval '1 hour',
 ${cents}/100.0,${cents}/100.0,round(${cents}/400.0,2),${cents}/100.0-round(${cents}/400.0,2),1,1,'USD',4);`;
