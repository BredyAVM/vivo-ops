import {readFileSync} from 'node:fs';
import {installCheque} from './b6-cheque-fixture.mjs';

export const reservationSql = name=>readFileSync(new URL('../../docs/grupos-tareas/'+name+'.sql',import.meta.url),'utf8');
// Installed in the synthetic order fixture only. A conventional $27 mixed
// order enters the native allocation with a fictitious snapshot rate of 10.
export async function setupVivoReservation(db){
  await installCheque(db);
  await db.exec(`
    alter table public.profiles add primary key(id);
    alter table public.clients add primary key(id);
    alter table public.crm_play_members add primary key(id),
      add column benefit_status text not null default 'available',add column eligible_at timestamptz;
    update public.crm_play_members set eligible_at=created_at;
    alter table public.orders add column total_bs_snapshot numeric;
    alter table public.order_items add column line_total_bs_snapshot numeric,add column pricing_fx_rate_snapshot numeric;
    update public.orders set total_bs_snapshot=total_usd*10,extra_fields='{"pricing":{"fx_rate":10}}';
    update public.order_items set line_total_bs_snapshot=line_total_usd*10,pricing_fx_rate_snapshot=10;
  `);
  for(const name of ['allocation','recheck','reserve'])await db.exec(reservationSql(name));
}
